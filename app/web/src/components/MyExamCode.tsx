import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatExamCode, isValidExamCode, normalizeExamCode } from "../examCode";
import { isLocalDev } from "../localDev";
import { fetchMyExamCode } from "../studentApi";

/**
 * The signed-in student's code for one test, or null when there is none to
 * show -- including when it cannot be fetched.
 *
 * Local development has no `/api` backend (an unknown path there answers
 * 200 with the app's own HTML), and no student accounts either, so nothing
 * is asked. Anywhere else the body is still checked before it is trusted:
 * a code ends up in a link's fragment and on screen, and "whatever the
 * response happened to contain" is not a code.
 */
async function loadMyExamCode(testPda: string): Promise<string | null> {
  if (isLocalDev) return null;
  const mine = await fetchMyExamCode(testPda).catch(() => null);
  const code = typeof mine?.code === "string" ? normalizeExamCode(mine.code) : "";
  return isValidExamCode(code) ? code : null;
}

/**
 * "Take test" for a self-service student, plus a way to see their exam code.
 *
 * ## Why a student with an account is shown a code at all
 *
 * The exam code is the credential that makes a roll number insufficient to
 * sit someone else's exam. Teacher-typed and CSV-imported students get it
 * on a printed slip; a self-service student has an account and no slip, so
 * the dashboard is their channel. The server hands it back only to the
 * account whose `join_requests` row holds that seat -- the roll number is
 * looked up server-side and never taken from the request, so one student
 * cannot ask for another's.
 *
 * ## Why it is fetched on demand
 *
 * Not on page load: a student can have many approved requests, and a call
 * per row would be N requests to reveal something most visits never need.
 * Once fetched it is also folded into the take-test link's *fragment*
 * (`#c=<code>`), which browsers never transmit, so clicking through lands
 * them in the exam without retyping 16 characters -- and the exam page
 * strips it from the address bar as it reads it.
 */
export default function MyExamCode({ testPda, rollNumber }: { testPda: string; rollNumber: number }) {
  const [code, setCode] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "none">("idle");
  const [copied, setCopied] = useState(false);

  const reveal = async () => {
    setState("loading");
    const mine = await loadMyExamCode(testPda);
    if (mine) {
      setCode(mine);
      setState("idle");
    } else {
      // Either an older test with no codes, or a seat whose code was never
      // issued. Neither is something the student can fix, and for the
      // first it is not a problem at all.
      setState("none");
    }
  };

  const copy = () => {
    if (!code) return;
    navigator.clipboard
      .writeText(formatExamCode(code))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {
        /* clipboard unavailable -- the code is on screen to read */
      });
  };

  const to = `/session/${testPda}/take?roll=${rollNumber}${code ? `#c=${code}` : ""}`;

  return (
    <>
      <Link to={to}>take test</Link>
      {code === null && state !== "none" && (
        <button type="button" disabled={state === "loading"} onClick={reveal}>
          {state === "loading" ? "loading..." : "show exam code"}
        </button>
      )}
      {code !== null && (
        <span className="row" style={{ gap: 6 }}>
          <code className="mono">{formatExamCode(code)}</code>
          <button type="button" onClick={copy}>
            {copied ? "copied" : "copy"}
          </button>
        </span>
      )}
      {state === "none" && <span className="hint">no exam code for this test</span>}
    </>
  );
}

/**
 * A `<Link>` to the exam that carries the student's code in the fragment,
 * once it has been fetched.
 *
 * Its own component, not an effect in the dashboard, because the dashboard
 * decides what "next test" is only after its early returns -- a hook there
 * would run conditionally. Here the fetch is tied to exactly the link it
 * affects, and renders the plain link immediately: the code is an
 * enhancement that arrives a moment later, never a thing the link waits on.
 * For a v1 test, or one with no code, the fetch yields nothing and the link
 * is exactly what it was.
 */
export function TakeLinkWithCode({
  testPda,
  rollNumber,
  className,
  children,
}: {
  testPda: string;
  rollNumber: number;
  className?: string;
  children: React.ReactNode;
}) {
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadMyExamCode(testPda)
      .then((mine) => {
        if (!cancelled && mine) setCode(mine);
      })
      .catch(() => {
        /* no code to carry -- the plain link still works */
      });
    return () => {
      cancelled = true;
    };
  }, [testPda]);

  return (
    <Link to={`/session/${testPda}/take?roll=${rollNumber}${code ? `#c=${code}` : ""}`} className={className}>
      {children}
    </Link>
  );
}
