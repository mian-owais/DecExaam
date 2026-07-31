import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import WalletCard from "../components/WalletCard";
import { useLog } from "../log";
import { describeError, programFor, sendInBatches } from "../solana";
import { listRegistrations, MAX_STUDENT_NAME_LEN, type StudentRegistrationAccount } from "../rollNumber";

export default function RegisterStudents() {
  const { pda } = useParams<{ pda: string }>();
  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<string[]>([""]);
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);

  const refresh = useCallback(() => {
    if (!sessionPda) return;
    listRegistrations(sessionPda)
      .then(setRoster)
      .catch((err) => log(`failed to load roster: ${describeError(err)}`));
  }, [sessionPda, log]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [refresh]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Register students</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  const nextRollNumber = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;

  const updateName = (i: number, value: string) =>
    setNames((ns) => ns.map((n, ni) => (ni === i ? value : n)));
  const addRow = () => setNames((ns) => [...ns, ""]);
  const removeRow = (i: number) => setNames((ns) => ns.filter((_, ni) => ni !== i));

  const handleRegister = async () => {
    if (!anchorWallet || !publicKey) {
      log("error: connect a wallet first");
      return;
    }
    const toRegister = names.map((n) => n.trim()).filter(Boolean);
    if (toRegister.length === 0) {
      log("error: add at least one student name");
      return;
    }
    const tooLong = toRegister.find((n) => n.length > MAX_STUDENT_NAME_LEN);
    if (tooLong) {
      log(`error: "${tooLong}" exceeds ${MAX_STUDENT_NAME_LEN} characters`);
      return;
    }

    setBusy(true);
    try {
      const program = programFor(anchorWallet);
      const startRoll = nextRollNumber;
      const instructions = await Promise.all(
        toRegister.map((name, i) =>
          program.methods
            .registerStudent(startRoll + i, name)
            .accounts({ testSession: sessionPda })
            .instruction()
        )
      );
      // Batched into as few transactions as possible: one wallet approval
      // covers every batch, not one per student.
      const batches = await sendInBatches(anchorWallet, instructions);
      log(
        `registered ${toRegister.length} student(s) as roll ${startRoll}-${startRoll + toRegister.length - 1} in ${batches} signature${batches === 1 ? "" : "s"}`
      );
      setNames([""]);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <WalletCard />

      <section className="card">
        <h2>Register students</h2>
        <p className="hint">
          Each name gets the next available roll number. Students use only their roll number to take the test and
          view their result -- no wallet needed.
        </p>
        <p className="hint">
          Anyone who knows a registered roll number can act as that student (submit answers, see their result) --
          there's no separate password. Fine for a classroom setting; don't rely on this for anything higher-stakes.
        </p>
        {names.map((name, i) => (
          <div className="row" key={i} style={{ marginBottom: 6 }}>
            <span style={{ minWidth: 90 }}>Roll {nextRollNumber + i}</span>
            <input value={name} onChange={(e) => updateName(i, e.target.value)} placeholder="student name" />
            <button type="button" disabled={names.length <= 1} onClick={() => removeRow(i)}>
              x
            </button>
          </div>
        ))}
        <div className="row wrap">
          <button type="button" onClick={addRow}>
            + add row
          </button>
          <button disabled={busy || !publicKey} onClick={handleRegister}>
            Register
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Registered students ({roster.length})</h2>
        {roster.length === 0 ? (
          <p className="hint">none yet</p>
        ) : (
          <div className="table-scroll">
            <table>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.rollNumber}>
                    <td>{r.rollNumber}</td>
                    <td>{r.name}</td>
                    <td className="mono">
                      <Link to={`/session/${sessionPda.toBase58()}/take?roll=${r.rollNumber}`}>take test</Link>
                    </td>
                    <td className="mono">
                      <Link to={`/session/${sessionPda.toBase58()}/results?roll=${r.rollNumber}`}>results</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
