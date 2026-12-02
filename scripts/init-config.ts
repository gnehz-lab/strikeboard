// initialize_config if it does not exist yet (caller becomes admin).
import { addrLink, configPda, connect, ensureConfig, main, PROGRAM_ID, RPC, txLink } from "./common";

main(async () => {
  const ctx = await connect();
  console.log(`rpc ${RPC} | program ${PROGRAM_ID.toBase58()} | wallet ${ctx.wallet.publicKey.toBase58()}`);
  const prog = await ctx.connection.getAccountInfo(PROGRAM_ID);
  if (!prog?.executable) throw new Error(`program ${PROGRAM_ID.toBase58()} is not deployed on this cluster`);
  const sig = await ensureConfig(ctx);
  const cfg = await ctx.program.account.config.fetch(configPda());
  if (sig) console.log(`initialized config ${configPda().toBase58()}\n  tx ${txLink(sig)}`);
  else console.log(`config already exists ${configPda().toBase58()}`);
  console.log(`  admin ${cfg.admin.toBase58()} market_count ${cfg.marketCount.toString()} paused ${cfg.paused}`);
  console.log(`  ${addrLink(configPda())}`);
});
