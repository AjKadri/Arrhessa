//! Runs every scenario of spec/scenarios.json against the contract: each step's events in
//! order, every expected error, and the final passport, wallets and contract balance.
//!
//! The file comes from the `spec` branch. Point ARRHESSA_SCENARIOS at a copy, or merge `spec`
//! so that ../../spec/scenarios.json exists.

mod common;

use std::collections::BTreeMap;

use arrhessa_passport::msg::ExecuteMsg;
use common::{custom_events, err_text, Suite, ADA_DID, DENOM};
use cosmwasm_std::{Addr, Binary, Timestamp};
use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use serde_json::{Map, Value};

const SECONDS_PER_DAY: u64 = 86_400;

fn load() -> Value {
    let path = std::env::var("ARRHESSA_SCENARIOS").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/scenarios.json").into()
    });
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "can't read {path} ({e}). spec/scenarios.json lives on the `spec` branch: merge it, \
             or set ARRHESSA_SCENARIOS to a copy"
        )
    });
    serde_json::from_str(&text).unwrap()
}

struct Run {
    suite: Suite,
    names: BTreeMap<String, Addr>,
    agent: SigningKey,
    chain_id: String,
    /// The owner DID the spec writes in its expected events, stood in for by the mock ME ID.
    spec_did: String,
}

impl Run {
    fn new(file: &Value, scenario: &Value) -> Self {
        let wallets: Vec<(String, u128)> = scenario["initial_wallets"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, amount)| (name.clone(), amount.as_str().unwrap().parse().unwrap()))
            .collect();
        let mut suite = Suite::with_wallets(&wallets);
        let chain_id = file["config"]["chain_id"].as_str().unwrap().to_string();
        // Noon UTC: at least an hour before the next midnight, as the format asks.
        let day = suite.app.block_info().time.seconds() / SECONDS_PER_DAY + 1;
        let cid = chain_id.clone();
        suite.app.update_block(|b| {
            b.chain_id = cid.clone();
            b.time = Timestamp::from_seconds(day * SECONDS_PER_DAY + SECONDS_PER_DAY / 2);
        });
        let names = [
            ("ada", &suite.ada),
            ("summarise", &suite.summarise),
            ("translate", &suite.translate),
            ("stranger", &suite.stranger),
            ("reporter", &suite.reporter),
        ]
        .into_iter()
        .map(|(n, a)| (n.to_string(), a.clone()))
        .collect();
        let key = common::hex(file["test_agent_private_key_hex"].as_str().unwrap());
        Run {
            suite,
            names,
            agent: SigningKey::from_slice(&key).unwrap(),
            chain_id,
            spec_did: file["config"]["owner_did"].as_str().unwrap().to_string(),
        }
    }

    fn addr(&self, name: &str) -> &Addr {
        self.names
            .get(name)
            .unwrap_or_else(|| panic!("unknown name {name}"))
    }

    /// Replaces names with addresses, the spec's owner DID with the mock one and $agent_pubkey.
    fn substitute(&self, v: &Value) -> Value {
        match v {
            Value::String(s) if s == "$agent_pubkey" => {
                let pk = self.agent.verifying_key().to_encoded_point(true);
                Value::String(Binary::from(pk.as_bytes()).to_base64())
            }
            Value::String(s) if *s == self.spec_did => Value::String(ADA_DID.into()),
            Value::String(s) => match self.names.get(s) {
                Some(a) => Value::String(a.to_string()),
                None => v.clone(),
            },
            Value::Array(items) => Value::Array(items.iter().map(|i| self.substitute(i)).collect()),
            Value::Object(m) => Value::Object(
                m.iter()
                    .map(|(k, v)| (k.clone(), self.substitute(v)))
                    .collect(),
            ),
            _ => v.clone(),
        }
    }

    /// Signs an IOU (already substituted) as the agent, the way spec/iou.md says.
    fn sign(&self, iou: &mut Map<String, Value>) {
        let field = |k: &str| iou[k].as_str().unwrap().to_string();
        let payee = field("payee");
        let digest = arrhessa_iou::digest(&arrhessa_iou::IouFields {
            chain_id: &self.chain_id,
            contract: self.suite.contract.as_str(),
            passport_id: field("passport_id").parse().unwrap(),
            payee: &payee,
            cumulative_amount: field("cumulative_amount").parse().unwrap(),
            seq: field("seq").parse().unwrap(),
        })
        .unwrap();
        let sig: Signature = self.agent.sign_prehash(&digest).unwrap();
        let sig = sig.normalize_s().unwrap_or(sig);
        iou.insert(
            "signature".into(),
            Value::String(Binary::from(sig.to_bytes().to_vec()).to_base64()),
        );
    }

    fn message(&self, raw: &Value) -> ExecuteMsg {
        let mut msg = self.substitute(raw);
        if let Some(settle) = msg.get_mut("settle") {
            self.sign(settle["iou"].as_object_mut().unwrap());
        }
        if let Some(report) = msg.get_mut("report_equivocation") {
            self.sign(report["first"].as_object_mut().unwrap());
            self.sign(report["second"].as_object_mut().unwrap());
        }
        serde_json::from_value(msg.clone())
            .unwrap_or_else(|e| panic!("the contract can't parse {msg}: {e}"))
    }
}

type Events = Vec<(String, BTreeMap<String, String>)>;

/// The spec writes "$block_time+N" for the step's block time in unix seconds plus N.
fn at_block_time(value: &str, now: u64) -> String {
    match value.strip_prefix("$block_time") {
        Some("") => now.to_string(),
        Some(rest) => match rest.strip_prefix('+').and_then(|n| n.parse::<u64>().ok()) {
            Some(n) => (now + n).to_string(),
            None => panic!("can't read the placeholder {value}"),
        },
        None => value.to_string(),
    }
}

fn expected_events(run: &Run, step: &Value, now: u64) -> Events {
    step["expect_events"]
        .as_array()
        .map(|evs| {
            evs.iter()
                .map(|e| {
                    let attrs = run.substitute(&e["attributes"]);
                    (
                        e["type"].as_str().unwrap().to_string(),
                        attrs
                            .as_object()
                            .unwrap()
                            .iter()
                            .map(|(k, v)| (k.clone(), at_block_time(v.as_str().unwrap(), now)))
                            .collect(),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

fn run_scenario(file: &Value, scenario: &Value) -> Result<(), String> {
    let name = scenario["name"].as_str().unwrap();
    let mut run = Run::new(file, scenario);
    for (i, step) in scenario["steps"].as_array().unwrap().iter().enumerate() {
        let here = format!("{name} step {}", i + 1);
        if let Some(secs) = step.get("advance_seconds") {
            run.suite.advance(secs.as_u64().unwrap());
            continue;
        }
        let ex = &step["execute"];
        let sender = run.addr(ex["sender"].as_str().unwrap()).clone();
        let funds: u128 = ex
            .get("funds")
            .map(|f| f.as_str().unwrap().parse().unwrap())
            .unwrap_or(0);
        let msg = run.message(&ex["msg"]);
        let now = run.suite.app.block_info().time.seconds();
        let res = run.suite.exec(&sender, &msg, funds);
        if step.get("expect_error").and_then(Value::as_bool) == Some(true) {
            if let Ok(r) = res {
                return Err(format!(
                    "{here}: expected an error, got {:?}",
                    custom_events(&r)
                ));
            }
            continue;
        }
        let res = res.map_err(|e| format!("{here}: failed: {}", err_text(e)))?;
        let got: Events = custom_events(&res)
            .into_iter()
            .map(|(t, a)| (t, a.into_iter().collect()))
            .collect();
        let want = expected_events(&run, step, now);
        if got != want {
            return Err(format!("{here}: events\n  got  {got:?}\n  want {want:?}"));
        }
        if matches!(msg, ExecuteMsg::CreatePassport { .. }) {
            // The scenarios call the passport "1"; a fresh contract's first passport is 1.
            let id = common::attr(&res, "wasm", "passport_id");
            if id != "1" {
                return Err(format!("{here}: passport id {id}, the scenarios need 1"));
            }
        }
    }

    let fin = &scenario["expect_final"];
    let p = run.suite.passport(1);
    let got = serde_json::json!({
        "status": serde_json::to_value(&p.status).unwrap(),
        "budget_remaining": p.budget_remaining.to_string(),
        "bond": p.bond.to_string(),
        "spent_today": p.spent_today.to_string(),
        "strikes": p.strikes,
    });
    if got != fin["passport"] {
        return Err(format!(
            "{name}: final passport\n  got  {got}\n  want {}",
            fin["passport"]
        ));
    }
    for (who, want) in fin["wallets"].as_object().unwrap() {
        let have = run.suite.balance(run.addr(who)).to_string();
        if have != want.as_str().unwrap() {
            return Err(format!("{name}: {who} holds {have}{DENOM}, want {want}"));
        }
    }
    let held = run.suite.balance(&run.suite.contract.clone()).to_string();
    if held != fin["contract_balance"].as_str().unwrap() {
        return Err(format!(
            "{name}: contract holds {held}, want {}",
            fin["contract_balance"]
        ));
    }
    Ok(())
}

#[test]
fn every_spec_scenario_passes() {
    let file = load();
    let scenarios = file["scenarios"].as_array().unwrap();
    let failures: Vec<String> = scenarios
        .iter()
        .filter_map(|s| run_scenario(&file, s).err())
        .collect();
    for s in scenarios {
        println!("{}", s["name"].as_str().unwrap());
    }
    assert!(
        failures.is_empty(),
        "{} of {} scenarios failed:\n{}",
        failures.len(),
        scenarios.len(),
        failures.join("\n")
    );
}
