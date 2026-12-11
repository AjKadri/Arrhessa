//! A local ME Hub for the passport contract: bank balances, block time, bech32 `me`
//! addresses and a stand-in for the x/did Stargate query that answers in the format Gate 0
//! recorded on mechain_400-1.

#![allow(dead_code)]

use std::collections::HashMap;

use anyhow::{bail, Result as AnyResult};
use arrhessa_passport::contract::{execute, instantiate, migrate, query};
use arrhessa_passport::did::DID_QUERY_PATH;
use arrhessa_passport::msg::{ExecuteMsg, InstantiateMsg, Passport, PayeeAllowance, QueryMsg};
use cosmwasm_std::{coins, Addr, Api, Binary, BlockInfo, Coin, Querier, Storage, Uint128, Uint64};
use cw_multi_test::addons::{MockAddressGenerator, MockApiBech32};
use cw_multi_test::{
    App, AppBuilder, AppResponse, BankKeeper, ContractWrapper, Executor, Stargate, WasmKeeper,
};

pub const DENOM: &str = "umec";
pub const ADA_DID: &str = "2612116569891";
/// Any well-formed compressed key will do until settle checks signatures.
pub const AGENT_PUBKEY_HEX: &str =
    "034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa";

/// One test ME ID: (did, active, kyc level).
#[derive(Clone)]
pub struct TestMeId {
    pub did: String,
    pub active: bool,
    pub kyc: u8,
}

pub struct MeHub {
    ids: HashMap<String, TestMeId>,
}

impl Stargate for MeHub {
    fn query(
        &self,
        _api: &dyn Api,
        _storage: &dyn Storage,
        _querier: &dyn Querier,
        _block: &BlockInfo,
        path: String,
        data: Binary,
    ) -> AnyResult<Binary> {
        if path != DID_QUERY_PATH {
            bail!("'{path}' path is not allowed from the contract");
        }
        // QueryDid { address = 1 }: 0x0a, one length byte (addresses are short), address bytes.
        assert_eq!(data[0], 0x0a);
        assert_eq!(data[1] as usize, data.len() - 2);
        let address = std::str::from_utf8(&data[2..])?.to_string();
        let Some(id) = self.ids.get(&address) else {
            // What wasmd hands the contract for an address with no ME ID.
            bail!("codespace: did, code: 111");
        };
        let level = ["NONE", "ONE", "TWO", "THREE", "FOUR", "FIVE"][id.kyc as usize];
        let status = if id.active {
            "DID_STATUS_ACTIVE"
        } else {
            "DID_STATUS_INACTIVE"
        };
        Ok(Binary::from(
            format!(
                r#"{{"info":{{"did":"{}","address":"{address}","pubkey":"","status":"{status}","regionId":"","kycLevel":"KYC_LEVEL_{level}","sub_account":""}}}}"#,
                id.did
            )
            .into_bytes(),
        ))
    }
}

type TestApp = App<
    BankKeeper,
    MockApiBech32,
    cosmwasm_std::testing::MockStorage,
    cw_multi_test::FailingModule<cosmwasm_std::Empty, cosmwasm_std::Empty, cosmwasm_std::Empty>,
    WasmKeeper<cosmwasm_std::Empty, cosmwasm_std::Empty>,
    cw_multi_test::StakeKeeper,
    cw_multi_test::DistributionKeeper,
    cw_multi_test::IbcFailingModule,
    cw_multi_test::GovFailingModule,
    MeHub,
>;

pub struct Suite {
    pub app: TestApp,
    pub contract: Addr,
    pub ada: Addr,
    pub bob: Addr,
    pub summarise: Addr,
    pub translate: Addr,
    pub stranger: Addr,
    pub reporter: Addr,
    /// Has an ME ID that is not active.
    pub inactive: Addr,
    /// Has an active ME ID at KYC level 0.
    pub unverified: Addr,
}

impl Suite {
    pub fn new() -> Self {
        Self::with_min_kyc(None)
    }

    pub fn with_min_kyc(min_kyc_level: Option<u8>) -> Self {
        let api = MockApiBech32::new("me");
        let addr = |n: &str| api.addr_make(n);
        let (ada, bob, summarise, translate, stranger, reporter, inactive, unverified) = (
            addr("ada"),
            addr("bob"),
            addr("summarise"),
            addr("translate"),
            addr("stranger"),
            addr("reporter"),
            addr("inactive"),
            addr("unverified"),
        );
        let mut ids = HashMap::new();
        let id = |did: &str, active, kyc| TestMeId {
            did: did.into(),
            active,
            kyc,
        };
        ids.insert(ada.to_string(), id(ADA_DID, true, 1));
        ids.insert(bob.to_string(), id("2612116569892", true, 2));
        ids.insert(inactive.to_string(), id("2612116569893", false, 1));
        ids.insert(unverified.to_string(), id("2612116569894", true, 0));

        let funded = [&ada, &bob, &stranger, &inactive, &unverified];
        let mut app = AppBuilder::new()
            .with_api(api)
            .with_stargate(MeHub { ids })
            .with_wasm(WasmKeeper::new().with_address_generator(MockAddressGenerator))
            .build(|router, _api, storage| {
                for a in funded {
                    router
                        .bank
                        .init_balance(
                            storage,
                            a,
                            vec![
                                Coin::new(1_000_000_000, DENOM),
                                Coin::new(1_000_000_000, "uatom"),
                            ],
                        )
                        .unwrap();
                }
            });
        let code = app.store_code(Box::new(
            ContractWrapper::new(execute, instantiate, query).with_migrate(migrate),
        ));
        let deployer = app.api().addr_make("deployer");
        let contract = app
            .instantiate_contract(
                code,
                deployer.clone(),
                &InstantiateMsg {
                    denom: DENOM.into(),
                    min_kyc_level,
                },
                &[],
                "arrhessa-passport",
                Some(deployer.to_string()),
            )
            .unwrap();
        Suite {
            app,
            contract,
            ada,
            bob,
            summarise,
            translate,
            stranger,
            reporter,
            inactive,
            unverified,
        }
    }

    pub fn pubkey() -> Binary {
        Binary::from(hex(AGENT_PUBKEY_HEX))
    }

    /// The create_passport every scenario in spec/scenarios.json starts with.
    pub fn standard_create(&self) -> ExecuteMsg {
        ExecuteMsg::CreatePassport {
            agent_pubkey: Self::pubkey(),
            budget: Uint128::new(100_000_000),
            bond: Uint128::new(200_000_000),
            per_call_cap: Uint128::new(1_000_000),
            daily_cap: Uint128::new(50_000_000),
            allowed: vec![
                PayeeAllowance {
                    payee: self.summarise.to_string(),
                    allowance: Uint128::new(5_000_000),
                },
                PayeeAllowance {
                    payee: self.translate.to_string(),
                    allowance: Uint128::new(5_000_000),
                },
            ],
        }
    }

    pub fn exec(&mut self, sender: &Addr, msg: &ExecuteMsg, funds: u128) -> AnyResult<AppResponse> {
        let funds: Vec<Coin> = if funds == 0 {
            vec![]
        } else {
            coins(funds, DENOM)
        };
        self.app
            .execute_contract(sender.clone(), self.contract.clone(), msg, &funds)
    }

    /// Creates the standard passport as ada and returns its id.
    pub fn create_standard(&mut self) -> u64 {
        let ada = self.ada.clone();
        let msg = self.standard_create();
        let res = self.exec(&ada, &msg, 300_000_000).unwrap();
        attr(&res, "wasm", "passport_id").parse().unwrap()
    }

    pub fn passport(&self, id: u64) -> Passport {
        self.app
            .wrap()
            .query_wasm_smart(
                &self.contract,
                &QueryMsg::Passport {
                    passport_id: Uint64::new(id),
                },
            )
            .unwrap()
    }

    pub fn advance(&mut self, seconds: u64) {
        self.app.update_block(|b| {
            b.time = b.time.plus_seconds(seconds);
            b.height += 1.max(seconds / 5);
        });
    }

    pub fn balance(&self, a: &Addr) -> u128 {
        self.app
            .wrap()
            .query_balance(a, DENOM)
            .unwrap()
            .amount
            .u128()
    }
}

pub fn hex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

/// The first value of `key` on an event of type `ty`.
pub fn attr(res: &AppResponse, ty: &str, key: &str) -> String {
    res.events
        .iter()
        .filter(|e| e.ty == ty)
        .flat_map(|e| e.attributes.iter())
        .find(|a| a.key == key)
        .map(|a| a.value.clone())
        .unwrap_or_else(|| panic!("no {key} on a {ty} event"))
}

/// The contract's own events (`wasm-*`), as the scenarios list them: type without the
/// prefix, and attributes without `_contract_address`.
pub fn custom_events(res: &AppResponse) -> Vec<(String, Vec<(String, String)>)> {
    res.events
        .iter()
        .filter_map(|e| e.ty.strip_prefix("wasm-").map(|t| (t.to_string(), e)))
        .map(|(t, e)| {
            let attrs = e
                .attributes
                .iter()
                .filter(|a| a.key != "_contract_address")
                .map(|a| (a.key.clone(), a.value.clone()))
                .collect();
            (t, attrs)
        })
        .collect()
}

/// The contract error's text, for asserting why a message failed.
pub fn err_text(e: anyhow::Error) -> String {
    e.root_cause().to_string()
}
