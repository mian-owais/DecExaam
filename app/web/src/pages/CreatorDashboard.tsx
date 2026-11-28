import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useWallet } from "../evm/wallet";
import WalletConnectButton from "../components/WalletConnectButton";
import { isLocalDev } from "../localDev";
import { sameAddress } from "../sessionShape";
import Badge from "../components/Badge";
import StatusBadge from "../components/StatusBadge";
import StatCard from "../components/StatCard";
import PageHeader from "../components/PageHeader";
import CopyableMono from "../components/CopyableMono";
import Icon from "../components/Icon";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import { TileButton, TileGrid, TileLink } from "../components/Tile";
import { useCreatorAuth } from "../creatorAuth";
import { useEnsureTeacherSession } from "../teacherAuth";
import { fetchCreatorBrand, updateCreatorBrand } from "../creatorApi";
import { uploadBrandLogo, brandLogoUrl, MAX_LOGO_BYTES } from "../brandLogo";
import { useLog } from "../log";
import type { SessionRosterStats } from "../rollNumber";
import { closeCandidates, closeSession, listSubmissions, removeStudents, REMOVE_CHUNK, sendCalls } from "../examInstructions";
import { CLOSE_CHUNK } from "../evm/batching";
import { buildCreatorRosterStats } from "../history";
import { cached, invalidate } from "../chainCache";
import {
  assertBatchLanded,
  chainTime,
  describeError,
  examFor,
  fetchSession,
  listTestSessions,
  parseSessionId,
  readExam,
  sendTx,
  sessionRoleFor,
  statusLabel,
  type SessionEntry,
} from "../chain";

type Row = SessionEntry;
type StatSlot = SessionRosterStats | "error" | undefined;

/**
 * The creator's own home base -- every session where the connected wallet
 * is the `authority`, across the whole contract, with per-session and
 * aggregate rollup stats. `SessionDashboard.tsx` remains the place to
 * actually *run* one session; this page only exists to find it again.
 */
/**
 * Shared by both places this dashboard links to /create: the "quick
 * actions" tile and the empty-state CTA shown when this wallet has zero
 * sessions. `status` comes from whatever CreatorAuthProvider already
 * knows -- this component never calls checkStatus() itself, so landing
 * on the dashboard directly (without going through CreatorLogin's
 * "Continue" first) never triggers a surprise wallet-signature prompt;
 * it just shows the plain link and lets /create's own guard (App.tsx's
 * RequireApprovedCreator) do the real check when clicked.
 */
function CreateTestCta({ variant }: { variant: "tile" | "text" }) {
  const { status } = useCreatorAuth();

  if (status && status !== "approved") {
    const message =
      status === "pending"
        ? "Your creator registration is awaiting Admin approval."
        : status === "none"
          ? "Register as a test creator before creating new tests."
          : status === "rejected"
            ? "Your creator registration wasn't approved."
            : "Your creator access was removed -- new tests are blocked.";
    const showRegisterLink = status === "none" || status === "rejected" || status === "removed";

    if (variant === "tile") {
      return (
        <TileButton
          icon="plus"
          title="Create a new test"
          description={message}
          disabled
          onClick={() => {}}
        />
      );
    }
    return (
      <span className="hint">
        {message}
        {showRegisterLink && (
          <>
            {" "}
            <Link to="/register/creator">{status === "none" ? "Register now" : "Register again"}</Link>.
          </>
        )}
      </span>
    );
  }

  return variant === "tile" ? (
    <TileLink to="/create" icon="plus" title="Create a new test" description="Author questions, schedule the exam window, and set signers." />
  ) : (
    <Link to="/create">Create a test</Link>
  );
}

/**
 * Sets or changes this wallet's white-label brand (name + logo), applied
 * to every test it creates (ClassResultSheet.tsx, certificateImage.ts).
 * Deliberately separate from CreatorRegister.tsx's one-time Branding
 * section: that form's write path (handleCreatorRegister) only ever
 * accepts a profile while status is pending/rejected/removed, so an
 * already-approved creator -- and every grandfathered wallet, approved
 * with a fully null profile from the start -- would otherwise have no
 * way to ever set a brand at all. This card is that way, via
 * api/auth/[action].ts's creator-update-brand action, which has no such
 * status restriction.
 */
function BrandingCard() {
  const { address } = useWallet();
  const ensureTeacherSession = useEnsureTeacherSession();
  const { log } = useLog();
  const [brandName, setBrandName] = useState("");
  const [brandLogoUri, setBrandLogoUri] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoaded(false);
    if (!address) return;
    // Local development has no /api backend (localDev.ts): the form just
    // starts blank, exactly as it does when no brand is on file.
    if (isLocalDev) {
      setLoaded(true);
      return;
    }
    let cancelled = false;
    fetchCreatorBrand(address)
      .then((brand) => {
        if (cancelled) return;
        setBrandName(brand.brandName ?? "");
        setBrandLogoUri(brand.brandLogoUri);
      })
      .catch(() => {
        // No brand on file yet, or the lookup failed -- the form just
        // starts blank either way.
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [address]);

  const handleLogoChange = async (file: File | null) => {
    if (!file) return;
    setLogoUploading(true);
    setError(null);
    try {
      await ensureTeacherSession();
      const { uri } = await uploadBrandLogo(file);
      setBrandLogoUri(uri);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLogoUploading(false);
    }
  };

  const handleSave = async () => {
    // Branding is stored by the API, and local development has none
    // (localDev.ts). Said plainly rather than as a parse error.
    if (isLocalDev) {
      setError("Branding is saved by the DecExam API, which isn't running in local development.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await ensureTeacherSession();
      await updateCreatorBrand({ brandName: brandName.trim() || undefined, brandLogoUri: brandLogoUri ?? undefined });
      log("Branding saved.");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  if (!address) return null;

  return (
    <section className="card">
      <h2>Branding</h2>
      <p className="hint">
        Shown on class result sheets and student certificates for every test this wallet creates. Leave blank to use
        DecExam's own branding.
      </p>
      {!loaded ? (
        <Skeleton height={80} />
      ) : (
        <>
          <div className="reg-form-grid">
            <div className="reg-field">
              <label htmlFor="creator-brand-name">Brand / company name</label>
              <input
                id="creator-brand-name"
                maxLength={64}
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
              />
            </div>
            <div className="reg-field">
              <label htmlFor="creator-brand-logo">Logo</label>
              <input
                id="creator-brand-logo"
                type="file"
                className="file-input"
                accept="image/png,image/jpeg,image/webp"
                disabled={logoUploading}
                onChange={(e) => handleLogoChange(e.target.files?.[0] ?? null)}
              />
              {logoUploading && <p className="hint">Uploading…</p>}
              {brandLogoUri && (
                <div className="brand-logo-previews">
                  {/* One preview, not two. This used to show the logo on
                      black as well, because the certificate was drawn on a
                      near-black canvas. The certificate is now a light
                      document and sets the logo on a white chip, so white
                      is the only background it actually renders against. */}
                  <div className="brand-logo-preview-chip brand-logo-preview-chip--light">
                    <img src={brandLogoUrl(brandLogoUri) ?? undefined} alt="" />
                    <span className="brand-logo-preview-caption">On certificates and result sheets</span>
                  </div>
                </div>
              )}
              {brandLogoUri && (
                <button type="button" className="btn-danger-ghost" onClick={() => setBrandLogoUri(null)}>
                  Remove logo
                </button>
              )}
              <p className="hint">PNG, JPEG, or WebP, up to {Math.round(MAX_LOGO_BYTES / (1024 * 1024))}MB.</p>
            </div>
          </div>
          {error && (
            <p className="hint error" role="alert">
              {error}
            </p>
          )}
          <div className="row wrap">
            <button type="button" disabled={saving || logoUploading} onClick={handleSave}>
              {saving ? "Saving..." : "Save branding"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export default function CreatorDashboard() {
  const { address, signer } = useWallet();
  const { log } = useLog();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Record<string, StatSlot>>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [pdaInput, setPdaInput] = useState("");
  const [pdaError, setPdaError] = useState<string | null>(null);

  const openById = () => {
    const sessionId = parseSessionId(pdaInput.trim());
    if (!sessionId) {
      setPdaError("that doesn't look like a valid test id (0x followed by 64 hex characters)");
      return;
    }
    setPdaError(null);
    navigate(`/session/${sessionId}`);
  };

  useEffect(() => {
    setSessions(null);
    setStats({});
    if (!address) return;

    let cancelled = false;
    // Cached: Home fetches this same list within the same minute whenever
    // a creator lands there first and then clicks through to "Your tests"
    // -- without this, that's the app's single most credit-expensive call
    // paid twice in a row for data that hasn't changed.
    cached("sessions", 60_000, listTestSessions)
      .then((all) => {
        if (cancelled) return;
        // Tests this wallet created *or* is a configured signer on -- a
        // signer needs to reach the session to approve it, and had no way
        // in before short of being sent the test id by hand.
        const mine = all.filter((s) => sessionRoleFor(s.account, address) !== null);
        // Painted immediately with what the session list already carries
        // (name, status, start time); stats fill in a moment later without
        // blocking the table, exactly as before.
        setSessions(mine);
        // The same helper Home uses (one paged roster read per test, a few
        // at a time), so the two pages can never disagree. Stats land
        // together rather than row by row.
        buildCreatorRosterStats(mine)
          .then((statsBySession) => {
            if (cancelled) return;
            const next: Record<string, SessionRosterStats | "error"> = {};
            for (const s of mine) {
              // A test whose roster could not be read is left out of the
              // map; mark it rather than leave its row spinning forever.
              next[s.sessionId] = statsBySession.get(s.sessionId) ?? "error";
            }
            setStats(next);
          })
          .catch(() => {
            if (cancelled) return;
            // One batched call means one failure mode: mark every row
            // rather than leaving them spinning forever.
            setStats(Object.fromEntries(mine.map((s) => [s.sessionId, "error" as const])));
          });
      })
      .catch((err) => {
        if (!cancelled) log(`error: failed to load your tests: ${describeError(err)}`);
      });

    return () => {
      cancelled = true;
    };
  }, [address, log, refreshTick]);

  const totals = useMemo(() => {
    let registered = 0;
    let certificatesIssued = 0;
    let loaded = 0;
    for (const s of sessions ?? []) {
      const stat = stats[s.sessionId];
      if (stat && stat !== "error") {
        registered += stat.registered;
        certificatesIssued += stat.certificatesIssued;
        loaded++;
      }
    }
    return { registered, certificatesIssued, loaded };
  }, [sessions, stats]);

  // Deleting a test closes its session on-chain (`closeSession`). Nothing
  // is refunded: there is no rent on this chain, and closing costs gas.
  // The contract allows it in two situations only:
  //
  //   - the test is still a draft (`created`) AND has no registered
  //     students. A draft that already has students is cleared first
  //     (`removeStudents`) and then closed;
  //   - results are published and the dispute window has passed. The
  //     students' records are cleared first (`closeCandidates`), since they
  //     cannot be reached once the session is gone.
  //
  // In between -- opened, results not yet published -- the session is the
  // record its results will be proven against and cannot be closed.
  // A closed test's id is retired for good; it can never be reused.
  const handleDelete = async (sessionId: string, name: string) => {
    if (!signer || !address) {
      log("error: connect a wallet first");
      return;
    }
    const label = name || "this test";
    const key = sessionId;
    setDeletingKey(key);
    try {
      // Read fresh rather than trusted from the row: the list is cached
      // for a minute, and every decision below turns on the test's status.
      const target = await fetchSession(sessionId);
      const forgetRow = () => {
        // Otherwise the closed test reappears the moment anything (this
        // page's own refresh, or a Home visit within the TTL) re-reads the
        // cached list.
        invalidate("sessions");
        setSessions((prev) => (prev ? prev.filter((s) => s.sessionId !== sessionId) : prev));
        setStats((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      };
      if (!target) {
        forgetRow();
        log(`"${label}" has already been closed`);
        return;
      }

      const finished = target.resultsPublishedAt > 0;
      const windowEnds = finished ? target.resultsPublishedAt + target.disputeWindowSeconds : 0;
      // Explained up front rather than discovered as a wallet popup followed
      // by an opaque on-chain failure.
      if (!finished && statusLabel(target.status) !== "created") {
        log(
          `error: "${label}" can't be deleted yet -- it has been opened but its results aren't published. ` +
            `Finish it first (end, reveal, score, publish); it can be deleted once the dispute window has passed.`
        );
        return;
      }
      if (finished) {
        // The contract judges the window by the chain's clock, not this
        // device's; fall back to the device only if the chain won't say.
        const now = await chainTime().catch(() => Math.floor(Date.now() / 1000));
        if (now < windowEnds) {
          log(
            `error: "${label}" can be deleted after its dispute window ends, on ` +
              `${new Date(windowEnds * 1000).toLocaleString()} -- results stay challengeable until then.`
          );
          return;
        }
      }
      if (!sameAddress(target.authority, address)) {
        log(`error: only the wallet that created "${label}" can delete it`);
        return;
      }

      // Every registered student has a roster row, before and after the
      // exam. After results it lists only the records not yet cleared,
      // which is what has to be cleared now (`submissionsCount` is not
      // reduced by clearing, so it cannot be used for this).
      const rolls = (await listSubmissions(readExam, sessionId)).map((r) => r.rollNumber);
      const students = rolls.length;
      // One wallet approval per transaction: the clearing transactions,
      // then the close itself.
      const approvals = Math.ceil(students / (finished ? CLOSE_CHUNK : REMOVE_CHUNK)) + 1;
      const confirmed = window.confirm(
        `Delete "${label}" permanently? This can't be undone. The test is closed on-chain and its id can never ` +
          `be reused. Closing costs a little gas; nothing is refunded.` +
          (finished
            ? `\n\nThis exam is finished. Deleting it removes the record its certificates are proven against, so ` +
              `they stop verifying.` +
              (students > 0
                ? ` ${students} student record${students === 1 ? "" : "s"} will be cleared first. ` +
                  `Expect ${approvals} wallet approvals.`
                : "")
            : students > 0
              ? `\n\nIt has ${students} registered student${students === 1 ? "" : "s"}; they will be removed first ` +
                `and their exam codes stop working. The gas funding already sent to their exam wallets is not ` +
                `returned by removing them. Expect ${approvals} wallet approvals.`
              : "")
      );
      if (!confirmed) return;

      const exam = examFor(signer);

      // Step one, confirmed before step two: the close is refused while a
      // draft still has registrations, and a finished test's records are
      // unreachable once the session is gone.
      if (students > 0) {
        if (finished) {
          assertBatchLanded(await closeCandidates(exam, sessionId, rolls), "clearing the student records");
        } else {
          assertBatchLanded(await removeStudents(exam, sessionId, rolls), "removing the students");
        }
      }

      await sendTx(() => sendCalls(exam, [closeSession(sessionId)]));
      if (await fetchSession(sessionId)) throw new Error("the test is still on-chain after closing it");
      forgetRow();
      log(`closed "${label}"`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setDeletingKey(null);
    }
  };
  if (!address) {
    return (
      <section className="card">
        <h2>Your tests</h2>
        <p className="hint">Connect a wallet to see the tests you've created.</p>
        <div className="row wrap" style={{ margin: "14px 0" }}>
          <WalletConnectButton />
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <PageHeader
          title="Your tests"
          // CopyableMono, not a raw <code>: it truncates the middle,
          // exposes the full value as a title, and adds the copy button --
          // which is the only thing anyone actually does with a 42-character
          // hex address. Same treatment as every other address in the app.
          description={
            <>
              Every test created by <CopyableMono value={address} />.
            </>
          }
          actions={
            // Icon + label, matching the creator home's Refresh. Same
            // action, same treatment -- the consistency point issue 1
            // raises about "Open" applies here too.
            <button type="button" className="icon-button" onClick={() => setRefreshTick((n) => n + 1)}>
              <Icon name="refresh" size={15} />
              Refresh
            </button>
          }
        />
        {sessions !== null && sessions.length > 0 && (
          <div className="stat-card-row">
            <StatCard icon="grid" value={sessions.length} label="Tests" />
            <StatCard
              icon="users"
              tone="success"
              value={totals.loaded < sessions.length ? "..." : totals.registered}
              label="Students registered"
            />
            <StatCard
              icon="award"
              tone="accent"
              value={totals.loaded < sessions.length ? "..." : totals.certificatesIssued}
              label="Certificates issued"
            />
          </div>
        )}
      </section>

      <BrandingCard />

      <section className="card">
        <h2>Quick actions</h2>
        <TileGrid>
          <CreateTestCta variant="tile" />
          <TileLink to="/guide?role=creator" icon="route" title="Read the guide" description="A step-by-step walkthrough of the whole test-creator flow." />
        </TileGrid>
      </section>

      <section className="card">
        <h2>Test list</h2>
        {sessions === null && <Skeleton height={140} />}
        {sessions !== null && sessions.length === 0 && (
          <EmptyState
            icon="grid"
            title="No tests yet"
            description="Tests you create with this wallet will show up here."
            action={<CreateTestCta variant="text" />}
          />
        )}
        {sessions !== null && sessions.length > 0 && (
          <div className="table-scroll table-cards">
            <table className="sessions-table">
              <colgroup>
                <col style={{ width: "34%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "20%" }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Test</th>
                  <th>Your role</th>
                  <th>Status</th>
                  <th>Registered</th>
                  <th>Certified</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => {
                  const key = s.sessionId;
                  const stat = stats[key];
                  const status = statusLabel(s.account.status);
                  const role = sessionRoleFor(s.account, address);
                  return (
                    <tr key={key}>
                      {/* The name is the row's most obvious target, so it
                          opens the test. A real <Link>, not a click
                          handler on the <td>: it is keyboard reachable,
                          middle-click and "open in new tab" work, and the
                          row keeps its own Delete button without the
                          nested-interactive mess a whole-row click makes.
                          `aria-label` because an unnamed test's link text
                          would otherwise just read "(unnamed test)". */}
                      <td data-label="Test">
                        <Link
                          className="row-title-link"
                          to={`/session/${key}`}
                          aria-label={`Open ${s.account.name || "unnamed test"}`}
                        >
                          {s.account.name || <span className="hint">(unnamed test)</span>}
                        </Link>
                      </td>
                      <td data-label="Your role">
                        <Badge tone={role === "authority" ? "accent" : "neutral"}>
                          {role === "authority" ? "Creator" : "Signer"}
                        </Badge>
                      </td>
                      <td data-label="Status">
                        <StatusBadge status={status} />
                      </td>
                      <td data-label="Registered">
                        {stat === undefined ? (
                          "…"
                        ) : stat === "error" ? (
                          <span className="hint error">failed to load</span>
                        ) : (
                          `${stat.registered} registered`
                        )}
                      </td>
                      <td data-label="Certified">{stat === undefined ? "…" : stat === "error" ? "-" : `${stat.certificatesIssued} certified`}</td>
                      <td>
                        <div className="row wrap">
                          {/* Open is the row's primary action and has to
                              look like it. As a bare <Link> it rendered as
                              plain text beside a bordered red Delete chip,
                              which inverted the hierarchy: the destructive
                              secondary action was the most prominent thing
                              in the cell. `.table-action` is the same
                              treatment the test-history table uses, so
                              "Open" now reads identically everywhere. */}
                          <Link className="table-action" to={`/session/${key}`}>
                            Open
                            <Icon name="arrowRight" size={14} />
                          </Link>
                          {/* Ghost, not a filled chip: destructive and
                              secondary, so it stays legible and clearly
                              dangerous without outweighing Open. The
                              border only appears on hover/focus. */}
                          {/* `closeSession` is authority-only
                              on-chain, so this can only ever succeed for
                              the creator -- offering it to a signer would
                              be a button that always fails. */}
                          {role === "authority" && (
                            <button
                              type="button"
                              className="btn-danger-ghost"
                              disabled={deletingKey === key}
                              onClick={() => handleDelete(s.sessionId, s.account.name)}
                            >
                              {deletingKey === key ? "Closing…" : "Delete"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* "Your tests" above only lists sessions where this wallet is the
          on-chain authority -- a wallet that's just a configured signer on
          someone else's test won't see it there. This is the fallback for
          that case, deliberately secondary (bottom of the page, small),
          not the page's main way in. */}
      <section className="card">
        <h3 style={{ fontSize: "0.85rem", marginBottom: 6 }}>Open a test by id</h3>
        <p className="hint">For a test you're a signer on but didn't create yourself.</p>
        <div className="row wrap">
          <input
            value={pdaInput}
            onChange={(e) => setPdaInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && openById()}
            placeholder="test id (0x...)"
          />
          {/* `type="button"` matters twice over: it is not a submit
              control, and without it this inherits the base `button`
              gradient -- making the page's *most* secondary action (the
              comment above says so) its loudest, and a third distinct
              style for the word "Open" on one screen. */}
          <button type="button" className="icon-button" onClick={openById}>
            Open
            <Icon name="arrowRight" size={14} />
          </button>
        </div>
        {pdaError && <p className="hint error">{pdaError}</p>}
      </section>
    </>
  );
}
