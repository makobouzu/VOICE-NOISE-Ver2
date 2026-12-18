"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Mode } from "@/lib/config";
import { firebaseEnabled } from "@/lib/firebase";
import { subscribeRecordings, type Recording } from "@/lib/recordings";

type Filter = "all" | Mode;
type Vis = "all" | "shown" | "hidden";

const fmtDate = (d: Date) =>
  d.toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtDur = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * /admin — list every recording and choose which ones the public site shows.
 * Nothing is deleted: hiding sets `hidden: true` on the document (audio file kept), and it can be undone.
 * The page and its API are behind Basic auth (src/proxy.ts); the change is written on the server
 * with a service account (/admin/api/visibility). Browsers cannot change it (security rules).
 */
export default function Admin() {
  const [recs, setRecs] = useState<Recording[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [vis, setVis] = useState<Vis>("all");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    document.body.dataset.mode = "voice";
    if (!firebaseEnabled) return;
    return subscribeRecordings(setRecs, (e) => setMsg(`読み込みエラー: ${e.message}`), 2000, true);
  }, []);

  const visible = useMemo(() => {
    const k = q.trim().toLowerCase();
    return recs.filter(
      (r) =>
        (filter === "all" || r.mode === filter) &&
        (vis === "all" || (vis === "hidden") === !!r.hidden) &&
        (!k || r.title.toLowerCase().includes(k) || r.description.toLowerCase().includes(k) || r.id.includes(k)),
    );
  }, [recs, filter, vis, q]);

  // drop selections that no longer exist (deleted elsewhere / filtered out)
  useEffect(() => {
    setSelected((s) => new Set([...s].filter((id) => visible.some((r) => r.id === id))));
  }, [visible]);

  /** hide (true) or show again (false) on the public site */
  const setHidden = useCallback(async (targets: Recording[], hidden: boolean) => {
    const ids = targets.filter((r) => !!r.hidden !== hidden).map((r) => r.id);
    if (!ids.length) return;
    if (
      hidden &&
      ids.length > 1 &&
      !window.confirm(`${ids.length} 件を公開サイトで非表示にします（データは残り、あとで再表示できます）。よろしいですか？`)
    )
      return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/admin/api/visibility", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-VN-Admin": "1" },
        body: JSON.stringify({ ids, hidden }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        updated?: string[];
        failed?: { id: string; error: string }[];
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      const failed = json.failed ?? [];
      const verb = hidden ? "非表示にしました" : "再表示しました";
      setMsg(
        failed.length
          ? `${json.updated?.length ?? 0} 件を${verb}。${failed.length} 件失敗 — ${failed[0].error}`
          : `${json.updated?.length ?? 0} 件を${verb}。`,
      );
    } catch (e) {
      setMsg(`変更できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setSelected(new Set());
    }
  }, []);

  /** add the map's area-search key (geohash) to older recordings */
  const backfill = useCallback(async () => {
    setBusy(true);
    setMsg("位置の検索キーを付けています…");
    try {
      const res = await fetch("/admin/api/backfill", { method: "POST", headers: { "X-VN-Admin": "1" } });
      const json = (await res.json().catch(() => ({}))) as { updated?: number; scanned?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setMsg(`${json.scanned ?? 0} 件を確認し、${json.updated ?? 0} 件に位置の検索キーを付けました。`);
    } catch (e) {
      setMsg(`付けられませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, []);

  /* ------------------------------------------------------------ states */
  if (!firebaseEnabled) return <Shell>Firebase が設定されていません（.env.local）。</Shell>;
  /* ------------------------------------------------------------- admin */
  const allChecked = visible.length > 0 && visible.every((r) => selected.has(r.id));
  const counts = {
    all: recs.length,
    voice: recs.filter((r) => r.mode === "voice").length,
    noise: recs.filter((r) => r.mode === "noise").length,
  };
  const visCounts = { all: recs.length, shown: recs.filter((r) => !r.hidden).length, hidden: recs.filter((r) => r.hidden).length };
  const picked = visible.filter((r) => selected.has(r.id));

  return (
    <Shell>
      <div className="admBar">
        <div className="seg">
          {(["all", "voice", "noise"] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {f !== "all" && <b className={`pin ${f}`} />}
              {f.toUpperCase()} <i>{counts[f]}</i>
            </button>
          ))}
        </div>
        <div className="seg">
          {(
            [
              ["all", "すべて"],
              ["shown", "表示中"],
              ["hidden", "非表示"],
            ] as [Vis, string][]
          ).map(([v, label]) => (
            <button key={v} className={vis === v ? "on" : ""} onClick={() => setVis(v)}>
              {label} <i>{visCounts[v]}</i>
            </button>
          ))}
        </div>
        <input className="admSearch" placeholder="タイトル・説明・IDで検索" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="admHide" disabled={busy || picked.length === 0} onClick={() => setHidden(picked, true)}>
          選択した {picked.length} 件を非表示
        </button>
        <button className="admShow" disabled={busy || picked.length === 0} onClick={() => setHidden(picked, false)}>
          再表示
        </button>
        <button
          className="admShow"
          disabled={busy}
          onClick={backfill}
          title="以前の録音に、地図の範囲検索用の位置キー（geohash）を付けます。何度実行しても問題ありません。"
        >
          BACKFILL（位置キー）
        </button>
      </div>
      {msg && <p className="admMsg">{msg}</p>}

      <table className="admTable">
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                checked={allChecked}
                onChange={(e) => setSelected(e.target.checked ? new Set(visible.map((r) => r.id)) : new Set())}
                aria-label="すべて選択"
              />
            </th>
            <th>公開</th>
            <th>日時</th>
            <th>モード</th>
            <th>タイトル / 説明</th>
            <th>長さ</th>
            <th>距離</th>
            <th>地点</th>
            <th>音声</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => (
            <tr key={r.id} className={`${selected.has(r.id) ? "sel" : ""} ${r.hidden ? "hid" : ""}`}>
              <td data-label="">
                <input
                  type="checkbox"
                  checked={selected.has(r.id)}
                  onChange={(e) =>
                    setSelected((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(r.id);
                      else n.delete(r.id);
                      return n;
                    })
                  }
                  aria-label={`${r.title} を選択`}
                />
              </td>
              <td data-label="公開">
                <button
                  className={`admToggle ${r.hidden ? "off" : "on"}`}
                  disabled={busy}
                  onClick={() => setHidden([r], !r.hidden)}
                  aria-pressed={!r.hidden}
                  title={r.hidden ? "クリックで再表示" : "クリックで非表示"}
                >
                  <span />
                  {r.hidden ? "非表示" : "表示中"}
                </button>
              </td>
              <td data-label="日時">{fmtDate(r.createdAt)}</td>
              <td data-label="モード">
                <span className={`admChip ${r.mode}`}>{r.mode.toUpperCase()}</span>
              </td>
              <td data-label="タイトル" className="admTitle">
                <b>{r.title}</b>
                {r.description && <span>{r.description}</span>}
                <small>
                  ID {r.id}
                  {r.uid ? ` · uploader ${r.uid.slice(0, 8)}` : ""}
                </small>
              </td>
              <td data-label="長さ">{fmtDur(r.duration)}</td>
              <td data-label="距離">{r.distance}m</td>
              <td data-label="地点">
                <a
                  href={`https://www.google.com/maps?q=${r.path[0].lat},${r.path[0].lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {r.path[0].lat.toFixed(5)}, {r.path[0].lng.toFixed(5)}
                </a>
              </td>
              <td data-label="音声">
                {r.audioUrl ? <audio controls preload="none" src={r.audioUrl} /> : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {visible.length === 0 && <p className="admEmpty">該当する録音はありません。</p>}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="adm">
      <header className="admHead">
        <h1>
          voice <span>|</span> noise <em>ADMIN</em>
        </h1>
        <div className="admUser">
          <a href="/">サイトへ ↗</a>
        </div>
      </header>
      <section className="admBody">{children}</section>
    </main>
  );
}
