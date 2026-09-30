import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Badge from "../components/Badge";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import PageHeader from "../components/PageHeader";
import Skeleton from "../components/Skeleton";
import StatCard from "../components/StatCard";
import { deleteCreator, fetchCreatorDetail, pruneCreatorTests, unlistCreatorTests, type CreatorDetail } from "../adminApi";
import { describeError } from "../errors";
import { useLog } from "../log";

type Pending = "unlist" | "delete" | "prune" | null;

/**
 * What one creator has actually done: every test they made, and per test
 * how many students are registered and certified.
 *
 * The counts come from chain because nothing else can answer them --
 * join_requests has no row for a student registered directly through
 * RegisterStudents.tsx, roll_labels has none for a self-service one, and
 * certificates have no database representation at all.
 */
export default function AdminCreatorDetail() {
  const { creatorId } = useParams<{ creatorId: string }>();
  const { log } = useLog();
  const [detail, setDetail] = useState<CreatorDetail | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!creatorId) return;
    try {
      setDetail(await fetchCreatorDetail(creatorId));
    } catch (err) {
      log(`error: ${describeError(err)}`);
    }
  }, [creatorId, log]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const confirmAction = async () => {
    if (!creatorId || !pending) return;
    setBusy(true);
    try {
      if (pending === "unlist") {
        const { unlisted } = await unlistCreatorTests(creatorId);
        log(`unlisted ${unlisted} test${unlisted === 1 ? "" : "s"}`);
        await refresh();
      } else if (pending === "prune") {
        const { pruned } = await pruneCreatorTests(creatorId);
        log(
          pruned > 0
            ? `removed ${pruned} record${pruned === 1 ? "" : "s"} for tests no longer on chain`
            : "nothing to remove -- every test here still exists on chain"
        );
        await refresh();
      } else {
        await deleteCreator(creatorId);
        log("creator account deleted -- their on-chain tests are unaffected");
      }
      setPending(null);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!creatorId) return <EmptyState icon="alert" title="No creator" description="This URL is missing a creator id." />;

  const tests = detail?.tests ?? [];
  const listedCount = tests.filter((t) => t.listed).length;
  // Rows the chain scan came back without counts for, when the scan itself
  // worked -- i.e. the session is gone and only the bookkeeping remains.
  // Gated on statsAvailable so an RPC outage never presents every test as
  // prunable.
  const staleCount = detail?.statsAvailable ? tests.filter((t) => t.registered === null).length : 0;
  // null (chain unavailable) must not read as 0 -- sum only when every
  // count is a real number, and show a dash otherwise.
  const sum = (pick: (t: (typeof tests)[number]) => number | null): number | null =>
    tests.some((t) => pick(t) === null) ? null : tests.reduce((n, t) => n + (pick(t) ?? 0), 0);
  const totalRegistered = sum((t) => t.registered);
  const totalCertified = sum((t) => t.certified);

  return (
    <>
      <PageHeader
        title="Creator"
        description={detail ? detail.wallet : "Loading..."}
        actions={<Link to="/admin/creators">Back to creators</Link>}
      />

      {detail === null ? (
        <Skeleton height={180} />
      ) : (
        <>
          <div className="stat-card-row">
            <StatCard icon="file" value={tests.length} label="Tests created" />
            <StatCard icon="globe" value={listedCount} label="Publicly listed" />
            <StatCard icon="users" value={totalRegistered ?? "--"} label="Students registered" />
            <StatCard icon="award" value={totalCertified ?? "--"} label="Certificates issued" />
          </div>

          {!detail.statsAvailable && (
            <p className="hint error">
              Could not read the chain, so registration and certificate counts are unavailable. The test list below
              comes from the database and is unaffected.
            </p>
          )}

          <section className="card">
            <div className="data-table-toolbar">
              <span className="data-table-count">
                {tests.length} test{tests.length === 1 ? "" : "s"}
              </span>
            </div>

            {tests.length === 0 ? (
              <EmptyState icon="file" title="No tests yet" description="This creator has not created any tests." />
            ) : (
              <div className="table-scroll table-cards">
                <table>
                  <thead>
                    <tr>
                      <th>Test</th>
                      <th>Listed</th>
                      <th>Questions</th>
                      <th>Registered</th>
                      <th>Certified</th>
                      <th>Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tests.map((t) => (
                      <tr key={t.testPda}>
                        <td data-label="Test">
                          {t.title ?? <span className="mono">{t.testPda}</span>}
                          {t.tier === null && (
                            /* On chain with no test_usage row: recordTest never
                               landed, so quota tracking does not know about it. */
                            <> <Badge tone="warning">Untracked</Badge></>
                          )}
                        </td>
                        <td data-label="Listed">
                          {t.listed ? <Badge tone="success">Listed</Badge> : <Badge tone="neutral">Private</Badge>}
                        </td>
                        <td data-label="Questions">{t.mcqCount ?? "--"}</td>
                        <td data-label="Registered">{t.registered ?? "--"}</td>
                        <td data-label="Certified">{t.certified ?? "--"}</td>
                        <td data-label="Created">
                          {t.createdAt ? new Date(t.createdAt).toLocaleDateString() : "--"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Account actions</h2>
            <p className="hint">
              These act on the DecExam account only. Tests already on chain, the students registered on them and any
              certificates issued all survive and stay independently verifiable -- no administrator can alter them.
            </p>
            <div className="row wrap">
              <button type="button" className="btn-danger-ghost" onClick={() => setPending("unlist")} disabled={listedCount === 0}>
                Unlist {listedCount} test{listedCount === 1 ? "" : "s"}
              </button>
              <button type="button" className="btn-danger-ghost" onClick={() => setPending("prune")} disabled={staleCount === 0}>
                Remove {staleCount} deleted test{staleCount === 1 ? "" : "s"}
              </button>
              <button type="button" className="btn-danger" onClick={() => setPending("delete")}>
                Delete account
              </button>
            </div>
          </section>
        </>
      )}

      <ConfirmModal
        open={pending === "unlist"}
        onClose={() => setPending(null)}
        onConfirm={confirmAction}
        busy={busy}
        tone="danger"
        title="Unlist this creator's tests"
        confirmLabel="Unlist"
        message={
          <>
            Removes {listedCount} test{listedCount === 1 ? "" : "s"} from public discovery, so students can no longer
            find or request {listedCount === 1 ? "it" : "them"}. The tests keep working for anyone holding a direct
            link, and students already registered are unaffected.
          </>
        }
      />

      <ConfirmModal
        open={pending === "prune"}
        onClose={() => setPending(null)}
        onConfirm={confirmAction}
        busy={busy}
        tone="danger"
        title="Remove records for deleted tests"
        confirmLabel="Remove records"
        message={
          <>
            {staleCount} test{staleCount === 1 ? "" : "s"} listed here {staleCount === 1 ? "has" : "have"} already been
            closed on chain, leaving only the bookkeeping row behind. This removes {staleCount === 1 ? "that row" : "those rows"}.
            <br />
            <br />
            Each one is re-checked against the chain first and only removed if the account is confirmed gone, so a test
            that still exists cannot be caught by this. It does <strong>not</strong> give back free-tier quota -- that is
            a separate lifetime counter and closing a test never refunded it.
          </>
        }
      />

      <ConfirmModal
        open={pending === "delete"}
        onClose={() => setPending(null)}
        onConfirm={confirmAction}
        busy={busy}
        tone="danger"
        title="Delete this creator account"
        confirmLabel="Delete account"
        message={
          <>
            The account is removed and this wallet can no longer sign in or create tests. Their {tests.length} existing
            test{tests.length === 1 ? "" : "s"}, every registration and every certificate stay on chain and remain
            verifiable -- deleting the account cannot remove them.
            {listedCount > 0 && (
              <>
                {" "}
                <strong>
                  {listedCount} test{listedCount === 1 ? " is" : "s are"} still publicly listed and will stay listed
                </strong>{" "}
                after this. Unlist {listedCount === 1 ? "it" : "them"} first if that is not what you want.
              </>
            )}
          </>
        }
      />
    </>
  );
}
