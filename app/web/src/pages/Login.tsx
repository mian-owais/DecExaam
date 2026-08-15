import { useNavigate } from "react-router-dom";
import Badge from "../components/Badge";
import { useRole } from "../role";

export default function Login() {
  const navigate = useNavigate();
  const { setRole } = useRole();

  const go = (role: "creator" | "taker", mode: "register" | "login") => {
    setRole(role);
    navigate(`/${mode}/${role}`);
  };

  return (
    <section className="hero">
      <div className="hero-copy">
        <p className="hero-eyebrow">Decentralized Examination</p>
        <h2>Exams, run on-chain.</h2>
        <p>
          Author multi-type tests with a hash-committed answer key, run them with zero wallet friction for students,
          and score immediately and deterministically once the key is revealed.
        </p>
        <div className="hero-badges">
          <Badge tone="accent">No wallet for students</Badge>
          <Badge tone="success">Commit-reveal answer key</Badge>
          <Badge tone="neutral">On-chain certificates</Badge>
        </div>
        <p className="hint" style={{ marginTop: 18 }}>
          Choose how you're using DecExam, and whether this is your first time.
        </p>
      </div>

      <div className="home-top-row">
        <section className="card">
          <h2>Test Creator</h2>
          <p className="hint">Author sessions, manage the roster, and run the exam lifecycle. Needs a wallet.</p>
          <div className="row wrap">
            <button type="button" onClick={() => go("creator", "register")}>
              Register (first time)
            </button>
            <button type="button" onClick={() => go("creator", "login")}>
              Login
            </button>
          </div>
        </section>

        <section className="card">
          <h2>Test Taker</h2>
          <p className="hint">Register for a test and answer questions. No wallet, no password -- just your name.</p>
          <div className="row wrap">
            <button type="button" onClick={() => go("taker", "register")}>
              Register (first time)
            </button>
            <button type="button" onClick={() => go("taker", "login")}>
              Login
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}
