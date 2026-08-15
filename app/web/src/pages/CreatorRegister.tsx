import { useNavigate } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";

/**
 * There's no sign-up step separate from connecting a wallet -- a wallet
 * IS the account, usable the moment it's connected, nothing to register
 * with a server first. This page exists to explain that plainly to a
 * first-time creator instead of leaving them looking for a form.
 */
export default function CreatorRegister() {
  const navigate = useNavigate();
  const { publicKey } = useWallet();

  return (
    <section className="card">
      <h2>Welcome to DecExam</h2>
      <p className="hint">
        There's no separate sign-up -- your Solana wallet is your account. Connect one below (it becomes the
        authority on any session you create) and you're ready to go.
      </p>
      <div className="row wrap" style={{ margin: "14px 0" }}>
        <WalletMultiButton />
      </div>
      {publicKey ? (
        <>
          <p className="hint">
            Connected as <code>{publicKey.toBase58()}</code>.
          </p>
          <button type="button" onClick={() => navigate("/create")}>
            Create your first session
          </button>
        </>
      ) : (
        <p className="hint">Connect a wallet above to continue.</p>
      )}
    </section>
  );
}
