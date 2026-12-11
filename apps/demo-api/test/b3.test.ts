// B3 check: 50 calls through SDK -> middleware -> mock, settled, balances to the base unit.
import { expect, it } from "vitest";
import { setup } from "./setup.ts";

it("settles 50 paid calls to the base unit", async () => {
  const { mock, post, settler, settlements, close } = await setup();
  let served = 0;
  for (let i = 0; i < 50; i++) {
    const response =
      i % 5 < 3
        ? await post("summarise", { text: `call ${i}` })
        : await post("translate", { text: `call ${i}`, to: "French" });
    if (response.status === 200) served++;
  }
  const byCount = [...settlements];
  await settler.flush();

  const passport = await mock.as("relayer").passport("1");
  const result = {
    served,
    summarise: mock.balanceOf("summarise").toString(),
    translate: mock.balanceOf("translate").toString(),
    budget_remaining: passport.budget_remaining,
    bond: passport.bond,
    contract_balance: mock.contractBalance().toString(),
    strikes: passport.strikes,
  };
  console.log("settled while calling:", byCount.join(" "));
  console.log("settled by final flush:", settlements.slice(byCount.length).join(" "));
  console.log(JSON.stringify(result, null, 2));
  expect(byCount).toEqual(["summarise@20", "translate@20"]);
  expect(result).toEqual({
    served: 50,
    summarise: "30000000",
    translate: "20000000",
    budget_remaining: "50000000",
    bond: "200000000",
    contract_balance: "250000000",
    strikes: 0,
  });
  await close();
});
