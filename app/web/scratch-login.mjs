// Reproduces findStudentSessions() exactly: unfiltered .all(), then match
// on lowercased name + sha256 of the normalized id.
import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const idl = JSON.parse(readFileSync("src/idl/decexam.json", "utf8"));
const endpoint = process.argv[4] ?? "https://api.devnet.solana.com";
const conn = new Connection(endpoint, { commitment: "finalized" });
const wallet = { publicKey: PublicKey.default, signTransaction: async () => {}, signAllTransactions: async () => {} };
const program = new anchor.Program(idl, new anchor.AnchorProvider(conn, wallet, { commitment: "finalized" }));

const NAME = process.argv[2], ID = process.argv[3];
const normalizeCnic = (c) => c.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const cnicHash = createHash("sha256").update(normalizeCnic(ID)).digest();
const normalizedName = NAME.trim().toLowerCase();

console.log(`endpoint: ${endpoint.replace(/api-key=.*/, "api-key=<redacted>")}`);
const t0 = Date.now();
const all = await program.account.studentRegistration.all();
console.log(`.all() returned ${all.length} registrations in ${Date.now() - t0}ms`);

const matches = [];
for (const { account } of all) {
  if (account.name.trim().toLowerCase() !== normalizedName) continue;
  const h = Buffer.from(account.cnicHash);
  if (h.length !== cnicHash.length || !h.equals(cnicHash)) continue;
  matches.push({ session: account.testSession.toBase58(), roll: account.rollNumber });
}
console.log(`\nmatches for name=${JSON.stringify(NAME)} id=${JSON.stringify(ID)}: ${matches.length}`);
for (const m of matches) console.log(`  session ${m.session}  roll ${m.roll}`);

// If it failed, say precisely which half failed.
if (matches.length === 0) {
  const byName = all.filter((a) => a.account.name.trim().toLowerCase() === normalizedName);
  console.log(`\n  name alone matched: ${byName.length}`);
  for (const b of byName) {
    console.log(`    roll ${b.account.rollNumber} session ${b.account.testSession.toBase58().slice(0,10)}...`);
    console.log(`      stored hash ${Buffer.from(b.account.cnicHash).toString("hex").slice(0,16)}...`);
    console.log(`      typed  hash ${cnicHash.toString("hex").slice(0,16)}...`);
  }
}
