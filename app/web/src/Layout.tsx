import { useState } from "react";
import { Link, Outlet, useParams } from "react-router-dom";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useValidatorHealth } from "./hooks";
import { useLog } from "./log";
import { loadRecentSession } from "./recentSession";

export default function Layout() {
  const healthy = useValidatorHealth();
  const { entries } = useLog();
  const { pda } = useParams();
  const currentSession = pda ?? loadRecentSession();
  const [logOpen, setLogOpen] = useState(true);

  return (
    <div className="app">
      <header>
        <h1>
          <Link to="/">DecExam</Link>
        </h1>
        <nav className="row wrap">
          <Link to="/">Home</Link>
          <Link to="/create">Create session</Link>
          {currentSession && <Link to={`/session/${currentSession}`}>Dashboard</Link>}
          {currentSession && <Link to={`/session/${currentSession}/register`}>Register students</Link>}
          {currentSession && <Link to={`/session/${currentSession}/take`}>Take test</Link>}
          {currentSession && <Link to={`/session/${currentSession}/results`}>Results</Link>}
          {currentSession && <Link to={`/session/${currentSession}/verify`}>Verify key</Link>}
          {currentSession && <Link to={`/session/${currentSession}/certificate`}>Certificate</Link>}
        </nav>
        <div className="row wrap">
          <span className={`pill ${healthy ? "ok" : "bad"}`}>
            validator: {healthy === null ? "checking..." : healthy ? "connected" : "unreachable"}
          </span>
          <WalletMultiButton />
        </div>
      </header>

      <main>
        <Outlet />
      </main>

      <section className="card">
        <h2 onClick={() => setLogOpen((v) => !v)} style={{ cursor: "pointer" }}>
          Activity log {logOpen ? "▾" : "▸"}
        </h2>
        {logOpen && (
          <ul className="log">
            {entries.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
