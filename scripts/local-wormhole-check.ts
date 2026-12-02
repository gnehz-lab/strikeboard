// LOCAL VALIDATOR (or devnet) check of the Pyth receiver's FULL Wormhole verification path, key-free.
//
// Hermes price-update endpoints need PYTH_API_KEY since 2026-08, but /v2/updates/publisher_stake_caps/latest
// is still public and returns a genuine guardian-signed accumulator update (PNAU) with the same VAA format.
// This script posts its VAA through the cloned Wormhole program exactly as `addPostPriceUpdates` does
// (init_encoded_vaa -> write_encoded_vaa x2 -> verify_encoded_vaa_v1 against the cloned GuardianSet), checks
// the encoded VAA is Verified, and closes it. (receiver.post_update is not attempted: the stake-caps merkle
// message is too large to fit in a transaction and is not a price feed message anyway.)
// If PYTH_API_KEY is set it instead posts a real SOL/USD price update with FULL verification.
import { Wallet } from "@coral-xyz/anchor";
import { LAMPORTS_PER_SOL, Keypair } from "@solana/web3.js";
import { connect, signAndSendVersioned, HERMES_URL, hermesLatest, isLocalRpc, main, txLink, FEEDS } from "./common";

main(async () => {
  const local = isLocalRpc();
  const funder = local && !process.env.WALLET ? Keypair.generate() : undefined;
  const ctx = await connect(funder ? { wallet: funder } : {});
  if (funder) {
    const s = await ctx.connection.requestAirdrop(funder.publicKey, 5 * LAMPORTS_PER_SOL); // local only
    await ctx.connection.confirmTransaction(s, "confirmed");
  }
  const { PythSolanaReceiver } = await import("@pythnetwork/pyth-solana-receiver");
  const { parseAccumulatorUpdateData } = await import("@pythnetwork/price-service-sdk");
  const receiver = new PythSolanaReceiver({ connection: ctx.connection, wallet: new Wallet(ctx.wallet) as any, treasuryId: 0 });

  const send = async (label: string, ixs: any[]) => {
    const txs = await receiver.batchIntoVersionedTransactions(ixs, { computeUnitPriceMicroLamports: 1000 });
    const sigs: string[] = [];
    for (const { tx, signers } of txs) {
      const sig = await signAndSendVersioned(ctx.connection, tx, [ctx.wallet, ...signers], { skipPreflight: true });
      console.log(`✔ ${label} ${txLink(sig)}`);
      sigs.push(sig);
    }
    return sigs;
  };

  if (process.env.PYTH_API_KEY) {
    const upd = await hermesLatest(FEEDS["SOL/USD"]);
    const b = receiver.newTransactionBuilder({ closeUpdateAccounts: false });
    await b.addPostPriceUpdates(upd.binary);
    const acct = b.getPriceUpdateAccount("0x" + FEEDS["SOL/USD"]);
    const txs = await b.buildVersionedTransactions({ computeUnitPriceMicroLamports: 1000 });
    for (const { tx, signers } of txs)
      console.log(`✔ posted ${txLink(await signAndSendVersioned(ctx.connection, tx, [ctx.wallet, ...signers]))}`);
    const pu = await receiver.fetchPriceUpdateAccount(acct);
    console.log(`price update ${acct.toBase58()} verification=${JSON.stringify(pu?.verificationLevel)} price=${pu?.priceMessage.price.toString()}`);
    return;
  }

  const r = await fetch(`${HERMES_URL}/v2/updates/publisher_stake_caps/latest?encoding=base64`);
  if (!r.ok) throw new Error(`hermes stake caps ${r.status}`);
  const data: string = ((await r.json()) as any).binary.data[0];
  const acc = parseAccumulatorUpdateData(Buffer.from(data, "base64"));
  const gsi = acc.vaa.readUInt32BE(1);
  const nsig = acc.vaa.readUInt8(5);
  console.log(`VAA: guardian set ${gsi}, ${nsig} signatures, ${acc.vaa.length} bytes, ${acc.updates.length} merkle update(s)`);

  const { postInstructions, encodedVaaAddress, closeInstructions } = await receiver.buildPostEncodedVaaInstructions(acc.vaa);
  await send("post+verify encoded VAA (all guardian signatures)", postInstructions);
  const ev = await ctx.connection.getAccountInfo(encodedVaaAddress, "confirmed");
  // EncodedVaa layout: disc(8) | status u8 (0 Unset, 1 Writing, 2 Verified) | write_authority | version | buf
  const status = ev?.data[8];
  console.log(`encoded VAA ${encodedVaaAddress.toBase58()} status=${status} (${status === 2 ? "VERIFIED" : "NOT verified"})`);
  if (status !== 2) throw new Error("VAA not verified");

  await send("close encoded VAA", closeInstructions);
  console.log("\nWormhole FULL verification of a live guardian-signed VAA works on this cluster.");
});
