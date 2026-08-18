import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useLog } from "../log";
import { describeError, statusLabel } from "../solana";
import { useTestSessionState } from "../hooks";
import { ensureStudentFunded, programForStudent } from "../studentIdentity";
import { deriveStudentKeypair, hashCnic, listRegistrations, MAX_STUDENT_NAME_LEN } from "../rollNumber";
import { saveCnic } from "../cnicStore";
import { saveRecentSession } from "../recentSession";

function stripCnicDashes(cnic: string): string {
  return cnic.replace(/-/g, "");
}

export default function RegisterSelf() {
  const { pda } = useParams<{ pda: string }>();
  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { log } = useLog();
  const { session } = useTestSessionState(sessionPda, null);
  const [name, setName] = useState("");
  const [cnic, setCnic] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [registeredRoll, setRegisteredRoll] = useState<number | null>(null);
  const secretRequired = !!session?.registrationSecretHash?.some((b) => b !== 0);

  useEffect(() => {
    if (sessionPda) saveRecentSession(sessionPda.toBase58());
  }, [sessionPda]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Join a test</h2>
        <p className="hint error">that's not a valid session link</p>
      </section>
    );
  }

  const status = session ? statusLabel(session.status) : null;
  const registrationOpen = status === "created" || status === "unlocked";

  const handleRegister = async () => {
    const trimmedName = name.trim();
    const trimmedCnic = stripCnicDashes(cnic.trim());
    if (!trimmedName) {
      log("error: enter your name");
      return;
    }
    if (trimmedName.length > MAX_STUDENT_NAME_LEN) {
      log(`error: name exceeds ${MAX_STUDENT_NAME_LEN} characters`);
      return;
    }
    if (!trimmedCnic) {
      log("error: enter your CNIC");
      return;
    }
    const trimmedSecret = secret.trim();
    if (secretRequired && !trimmedSecret) {
      log("error: enter the registration secret for this session");
      return;
    }

    setBusy(true);
    try {
      // Re-fetch right before picking a roll number to keep the race window
      // (two students registering at the same instant) as small as
      // possible; the on-chain PDA-uniqueness check is the real guard --
      // this just avoids an unnecessary retry in the common case.
      let roster = await listRegistrations(sessionPda);
      const cnicHash = await hashCnic(trimmedCnic);

      // A handful of attempts in case of a roll-number collision (two
      // students registering at once) -- each retry re-picks the next free
      // number and tries again, rather than failing outright.
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const rollNumber = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;
        try {
          const studentKeypair = await deriveStudentKeypair(sessionPda, rollNumber);
          await ensureStudentFunded(studentKeypair);
          const program = programForStudent(studentKeypair);
          await program.methods
            .selfRegisterStudent(rollNumber, trimmedName, Array.from(cnicHash), trimmedSecret)
            .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
            .rpc();
          saveCnic(sessionPda, rollNumber, trimmedCnic);
          setRegisteredRoll(rollNumber);
          log(`registered as roll number ${rollNumber}`);
          return;
        } catch (err) {
          lastErr = err;
          roster = await listRegistrations(sessionPda);
        }
      }
      throw lastErr ?? new Error("could not find a free roll number");
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  if (registeredRoll !== null) {
    return (
      <section className="card">
        <h2>You're registered</h2>
        <div className="verify-hero verify-hero-ok">
          <span className="verify-hero-icon">✓</span>
          <div>
            <p className="verify-hero-title">Roll number {registeredRoll}</p>
            <p className="hint" style={{ margin: 0 }}>
              Write this down -- it's what you'll use to take the test and check your result. No wallet, no password.
            </p>
          </div>
        </div>
        <p style={{ marginTop: 12 }}>
          <Link to={`/session/${sessionPda.toBase58()}/take?roll=${registeredRoll}`}>Go to the test</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>{session?.name || "Join a test"}</h2>
      <p className="mono">{sessionPda.toBase58()}</p>
      <p className="hint">
        No wallet needed -- just your name and CNIC. You'll be given a roll number to use for everything else.
      </p>

      {!session && <p className="hint">loading session...</p>}
      {session && !registrationOpen && (
        <p className="hint error">Registration is closed for this session (status: {status}).</p>
      )}
      {session && registrationOpen && (
        <>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="your full name" />
          </label>
          <label style={{ marginTop: 8, display: "block" }}>
            CNIC
            <input
              value={cnic}
              onChange={(e) => setCnic(stripCnicDashes(e.target.value))}
              placeholder="CNIC (e.g. 4210112345671)"
            />
          </label>
          <p className="hint">
            Your CNIC is never stored on-chain -- only its hash, so the same ID can't register twice for this
            session. The plaintext stays only in this browser.
          </p>
          {secretRequired && (
            <label style={{ marginTop: 8, display: "block" }}>
              Registration secret
              <input
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="ask your teacher for this"
              />
            </label>
          )}
          <button
            disabled={busy || (secretRequired && !secret.trim())}
            onClick={handleRegister}
            style={{ marginTop: 8 }}
          >
            {busy ? "registering..." : "Register"}
          </button>
        </>
      )}
    </section>
  );
}
