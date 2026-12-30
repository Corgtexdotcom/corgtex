"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, House, Inbox, RefreshCw, Search, SquareCheckBig, X } from "lucide-react";
import { WorkspaceAccessChanged } from "../WorkspaceRecovery";
import { companyView, selectedLoad } from "./company";
import { LotLookup } from "./LotLookup";
import { parseLotReference } from "./lot-reference";
import { Inspector } from "./Inspector";
import { watchVisiblePage } from "./revalidate";
import {
  acceptedTask, batchOutcome, changedHandoffs, entryKey, forgetConversation, home, keyboardMatch, locate, lotsAt, makeIndex, matches, ownersChanged, personId, retireBatch, retireOffer, roomSize, sceneAt, watchAgents,
  type Acceptance, type BatchCheck, type Data, type Focus, type HandoffScope, type PanelProps, type WorldUpdate,
} from "./model";
import { Pager, Rows, Switch, View } from "./View";
import s from "./world.module.css";

type Props = { initial: Data; api: string; base?: string; focusEnabled?: boolean; actionId?: string; flowPage?: number; mapOnly?: boolean };
type Pages = {
  flowPage: number; batchPage: number; before?: string; peerId?: string;
  receipts?: { batchId: string; page: number; holdPage?: number };
};
const first = { flowPage: 1, batchPage: 1 };
type Part = "inbox" | "agents" | "operations";
type Notice = { text: string; error?: boolean; stale?: boolean; failedPart?: Part; handoff?: string; batchId?: string };

// Default focus scrolling can leave a button behind the fixed mobile navigation.
function focusRecovery(target: HTMLElement | null, from?: HTMLElement | null) {
  if (!target || (document.activeElement !== document.body && document.activeElement !== from)) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
}

export function World({ initial, api, base, focusEnabled, actionId, flowPage = 1, mapOnly = false }: Props) {
  const t = useTranslations("world");
  const work = useTranslations("worldWork");
  const locale = useLocale();
  const [snapshot, setData] = useState(initial);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const data = useMemo(() => loadingInbox
    ? { ...snapshot, inbox: { items: [], nextBefore: null, peerId: null } }
    : snapshot, [snapshot, loadingInbox]);
  const [opening, setOpening] = useState(mapOnly);
  const [path, setPath] = useState<Focus[]>(() => {
    if (actionId) return [home, { kind: "task", id: actionId }];
    const batch = initial.selectedBatch;
    if (!batch) return [home];
    return [home, { kind: batch.delivery && !batch.delivery.arrivedAt ? "delivery" : "batch", id: batch.id }];
  });
  const [flat, setFlat] = useState(false);
  const [term, setTerm] = useState("");
  const [offer, setOffer] = useState<string>();
  const [directoryReady, setDirectoryReady] = useState(!mapOnly);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(mapOnly);
  const [taskRefresh, setTaskRefresh] = useState(0);
  const [denied, setDenied] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [batchRecovery, setBatchRecovery] = useState<{ id: string; label?: string; text: string }>();
  const start = useMemo(() => ({ ...first, flowPage }), [flowPage]);
  const [pages, setPages] = useState<Pages>(start);
  const [page, setPage] = useState<number>();
  const panel = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const [returnOffer, setReturnOffer] = useState<string>();
  const retryButton = useRef<HTMLButtonElement>(null);
  const recoveringBatchId = useRef<string | undefined>(undefined);
  const unconfirmed = useRef<BatchCheck | null>(null);
  const recovering = useRef<{ offerId: string; peerId: string } | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const selectedBatch = useRef(initial.selectedBatch?.id);
  const selectedStage = useRef<Focus | undefined>(undefined);
  const directoryRoles = useRef(initial.roles);
  const lastOperations = useRef(0);
  const fullRead = useRef(0);
  const lastPage = useRef<{ inbox: Data["inbox"]; before?: string }>({ inbox: initial.inbox });
  const lastInbox = useRef(0);
  const seen = useRef(initial.inbox.items.at(-1)?.id ?? null);
  const retry = useRef<{ payload: string; requestId: string } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const me = initial.viewer.id;
  const focus = path[path.length - 1];
  const choosing = focus.kind === "task" && offer === focus.id;
  const pendingBatch = (focus.kind === "batch" || focus.kind === "delivery") && batchRecovery?.id === focus.id
    ? batchRecovery : undefined;
  const index = useMemo(() => makeIndex(data, opening), [data, opening]);
  const batch = focus.kind === "batch" || focus.kind === "delivery" ? index.company.records.get(focus.id) : undefined;
  const viewingBatch = !!batch;
  const place = locate(data, index, focus, path.slice().reverse().find(f => f.kind === "circle")?.id);
  const company = place.kind === "campus" && !place.id ? companyView(index.company, focus) : null;
  const pageSize = place.kind === "campus" ? 7 : place.kind === "factory" ? 8 : roomSize;
  const total = company ? 1 : Math.max(1, Math.ceil(place.entries.length / pageSize));
  const current = Math.min(total - 1, page ?? place.page);
  const entries = company?.entries ?? place.entries.slice(current * pageSize, (current + 1) * pageSize);
  const q = term.trim().toLowerCase();
  const lookupButton = useRef<HTMLButtonElement>(null);
  const hits = useMemo(() => index.find(q), [index, q]);
  const ref = parseLotReference(q)?.code;
  const lot = base && (!hits.length || /[0-9-]/.test(q) || hits.some(hit => hit.lotRef === ref)) ? ref : undefined;
  // Even a visible match can have a twin on a later page. Keep ordinary
  // directory hits separate and never choose between a person and a slip.
  const results = lot ? hits.filter(hit => hit.lotRef !== lot) : hits;
  const watchedId = focus.kind === "role" ? focus.id : focus.viaRole?.roleId;
  const watchedRole = watchedId ? data.roles.find(role => role.id === watchedId) : undefined;
  const watchedEvent = focus.kind === "person" ? snapshot.inbox.items.find(item => personId(item, snapshot) === focus.id)?.id : undefined;
  const watchHandoffs = data.inbox.items.some(item => item.kind !== "CHAT" && (
    focus.kind === "inbox" || (focus.kind === "person" && personId(item, data) === focus.id)
    || (focus.kind === "home" && item.status === "pending")));
  const watchAgent = watchAgents(data.agents, focus);

  const leaveConversation = useCallback((peerId: string) => {
    recovering.current = undefined;
    setReturnOffer(undefined);
    setLoadingInbox(false);
    setData(previous => forgetConversation(previous, peerId));
    setPath([home]);
    setOffer(undefined);
    setTerm("");
    setPages(first);
  }, []);

  const refresh = useCallback(async (next: Pages, part?: Part, acceptance?: Acceptance): Promise<boolean> => {
    request.current?.abort();
    const control = new AbortController();
    request.current = control;
    setReading(true);
    if (!part) setDirectoryReady(false);
    // A background response may arrive after Hide or a move to another
    // delivery. Only a deliberate receipt selection can open that list.
    const commitPages = () => setPages(current => current.receipts === next.receipts
      ? next : { ...next, receipts: current.receipts });
    try {
      const query = new URLSearchParams();
      const recovery = !part ? recovering.current : undefined;
      // History may be hidden during retry. Keep checking the last visible
      // conversation before re-enabling its draft for this member ID.
      const watch = recovery?.offerId ?? (next.peerId && (!part || part === "inbox")
        ? lastPage.current.inbox.items.find(item => personId(item, initial) === next.peerId)?.id : undefined);
      if (watch) query.set("watch", watch);
      const { receipts, ...params } = next;
      for (const [k, v] of Object.entries(params)) if (v) query.set(k, String(v));
      if (part) query.set("part", part);
      if (acceptance) query.set("acceptance", acceptance.receiptId);
      const check = unconfirmed.current;
      if (selectedBatch.current && (!part || part === "operations")) {
        query.set("batchId", selectedBatch.current);
        if (check?.id === selectedBatch.current) query.set("verifyRequest", check.requestId);
        if (receipts?.batchId === selectedBatch.current) {
          query.set("receiptPage", String(receipts.page));
          if (receipts.holdPage) query.set("holdPage", String(receipts.holdPage));
        }
      }
      if (part === "operations" && selectedStage.current?.stage !== undefined) {
        query.set("flowId", selectedStage.current.id);
        query.set("stage", String(selectedStage.current.stage));
      }
      const signal = query.has("verifyRequest") || watch
        ? AbortSignal.any([control.signal, AbortSignal.timeout(20_000)]) : control.signal;
      const response = await fetch(api + "?" + query, { cache: "no-store", signal });
      if (control.signal.aborted) return false;
      const peerId = recovery?.peerId ?? next.peerId;
      if (response.status === 404 && peerId && (!part || part === "inbox")) {
        // Retry without the expired thread. Only an unfiltered denial means
        // the workspace itself is unavailable.
        leaveConversation(peerId);
        return refresh(first);
      }
      if ([401, 403].includes(response.status) || (!part && response.status === 404)) { setDenied(true); return false; }
      if (!response.ok) throw Error();
      const fresh: Data | WorldUpdate = await response.json();
      if (control.signal.aborted) return false;
      const partial = "changes" in fresh;
      if (fresh.accessRevision !== initial.accessRevision || (partial ? fresh.memberId : fresh.viewer.id) !== me ||
        (partial ? fresh.workspaceId : fresh.workspace.id) !== initial.workspace.id) {
        setDenied(true);
        return false;
      }
      // Never pair new action permissions with a superseded list of colleagues.
      // Only a changed roster needs a full read, including the new owners’ profiles.
      if (partial && ownersChanged(directoryRoles.current, fresh.owners)) return await refresh(next);
      const patch = partial ? fresh.changes : fresh;
      const verifying = check && query.has("verifyRequest") && unconfirmed.current === check;
      if (verifying && (!patch.flows || patch.selectedBatch === undefined
        || (patch.selectedBatch && patch.selectedBatch.id !== check.id))) throw Error();
      if (patch.flows) {
        lastOperations.current = Date.now();
        setBatchRecovery(undefined);
      }
      if (!partial) {
        setDirectoryReady(true);
        recovering.current = undefined;
        fullRead.current = Date.now();
        directoryRoles.current = fresh.roles;
        setOpening(false);
      }
      // An unrelated poll cannot clear a failed read or an unconfirmed write.
      if (verifying) {
        unconfirmed.current = null;
        if (selectedBatch.current === check.id) {
          setNotice({ ...batchOutcome(check, patch.selectedBatch, t), batchId: check.id });
        }
      } else {
        setNotice(previous => previous?.stale && (!partial || previous.failedPart === part) ? undefined : previous);
      }
      if (patch.inbox) {
        const prior = lastPage.current;
        const sameLatest = !next.before && !prior.before && patch.inbox.peerId === prior.inbox.peerId;
        const changed = partial && changedHandoffs(prior.inbox.items, patch.inbox.items, sameLatest);
        lastInbox.current = Date.now();
        lastPage.current = { inbox: patch.inbox, before: next.before };
        setLoadingInbox(false);
        if (!next.before && !next.peerId) seen.current = patch.inbox.items.at(-1)?.id ?? null;
        if (acceptance && partial && changed) {
          const task = acceptedTask(acceptance, me, patch.inbox.items, changed, fresh.assignment);
          if (task) {
            // Only this decision was refreshed. Keep the normal full-read
            // deadline and recheck the roster before another handoff.
            if (next.peerId) seen.current = acceptance.receiptId;
            setDirectoryReady(false);
            setData(previous => ({ ...previous, ...patch, actions: previous.actions.map(a => a.id === task.id ? task : a) }));
            commitPages();
            return true;
          }
          changed.add(acceptance.task.id);
        }
        if (changed && changed.size) {
          // Remove superseded rows immediately, even if restoring the current
          // directory fails. Keep the conversation mounted and its draft intact.
          setData(previous => ({ ...previous, ...patch, actions: previous.actions.filter(a => !changed.has(a.id)) }));
          commitPages();
          return refresh(next);
        }
      }
      setData(previous => ({ ...previous, ...patch }));
      commitPages();
      return true;
    } catch {
      if (!control.signal.aborted && fullRead.current) setNotice({ error: true, stale: true, failedPart: part, text: t("stale") });
      return false;
    } finally {
      if (request.current === control) { request.current = null; setReading(false); }
    }
  }, [api, me, initial, leaveConversation, t]);

  useEffect(() => {
    if (mapOnly) void refresh(start);
    else lastOperations.current = fullRead.current = Date.now();
    return () => request.current?.abort();
  }, [mapOnly, refresh, start]);
  // Map and list rows omit follow-ups and related holds. Read only the chosen
  // delivery, without interrupting a pending write or retrying a failed read.
  useEffect(() => {
    if (viewingBatch && data.selectedBatch?.id !== focus.id && !reading && !busy && !denied && !notice?.error) {
      void refresh(pages, "operations");
    }
  }, [viewingBatch, data.selectedBatch?.id, focus.id, reading, busy, denied, notice?.error, refresh, pages]);
  // A linked reply opens the private history for the desk. Other readers
  // should land on the current contacts, including on a narrow screen.
  useEffect(() => {
    if (opening || !viewingBatch || data.selectedBatch?.id !== focus.id) return;
    const query = new URLSearchParams(window.location.search);
    if (query.get("batchId") === focus.id && query.has("replyVersion")) {
      focusRecovery(panel.current?.querySelector<HTMLElement>("[data-client-desk]") ?? null);
    }
  }, [opening, viewingBatch, data.selectedBatch?.id, focus.id]);
  useEffect(() => {
    if (notice?.handoff || pendingBatch) focusRecovery(retryButton.current);
    // A background read can restore the batch before someone presses Refresh.
    else if (recoveringBatchId.current === focus.id || (notice?.batchId && notice.batchId === focus.id)) {
      focusRecovery(panel.current?.querySelector<HTMLElement>("h2") ?? panel.current);
    }
    recoveringBatchId.current = pendingBatch?.id;
  }, [notice?.handoff, notice?.batchId, pendingBatch, focus.id]);
  useEffect(() => {
    if (!returnOffer || loadingInbox) return;
    const target = panel.current?.querySelector<HTMLElement>(`[data-offer="${CSS.escape(returnOffer)}"]`);
    focusRecovery(target ?? panel.current, backButton.current);
  }, [returnOffer, loadingInbox]);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(undefined), 3400);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (denied) return;
    let last = Date.now();
    let lastRoleCheck = 0;
    return watchVisiblePage(async (abort, foreground) => {
      if (request.current || sending.current) return;
      if (foreground && loadingInbox) {
        await refresh(pages, "inbox");
        return;
      }
      if (foreground && focus.kind === "agent") {
        await refresh(pages, "agents");
        return;
      }
      // A role can rotate without an inbox event. Keep the search, but
      // recheck its recipients when the person returns to choose one.
      if (foreground && choosing) {
        await refresh(pages);
        return;
      }
      try {
        const query = new URLSearchParams({ signal: "1" });
        if (watchedEvent) query.set("watch", watchedEvent);
        if (watchedRole && (foreground || Date.now() - lastRoleCheck >= 12000)) {
          query.set("circleId", watchedRole.circleId);
          query.set("roleId", watchedRole.id);
          lastRoleCheck = Date.now();
        }
        const response = await fetch(api + "?" + query, { cache: "no-store", signal: abort });
        if (abort.aborted) return;
        if ([401, 403, 404].includes(response.status)) { setDenied(true); return; }
        if (!response.ok) return;
        const signal = await response.json();
        if (abort.aborted || sending.current || request.current) return;
        if (signal.memberId !== me || signal.workspaceId !== initial.workspace.id ||
          signal.accessRevision !== initial.accessRevision) { setDenied(true); return; }
        if (opening) return;
        if (watchedEvent && signal.watchExpired) {
          // The peer may no longer be in the directory. Drop the old thread,
          // including its draft and history cursor, before fetching fresh data.
          leaveConversation(focus.id);
          setOpening(true);
          setNotice({ text: work("chatGone") });
          await refresh(first);
          return;
        }
        if (watchedRole && signal.roleRevision !== undefined && signal.roleRevision !== watchedRole.revision) {
          // Hide the superseded role immediately. Keep a personal conversation
          // mounted so only the sender can choose to readdress their draft.
          setData(previous => ({ ...previous, roles: previous.roles.filter(role => role.id !== watchedRole.id) }));
          if (focus.kind === "role") setOpening(true);
          await refresh(pages);
          return;
        }
        const expired = Date.now() - fullRead.current > 180000;
        const showsStages = focus.kind === "role" || focus.kind === "circle";
        const updateRoutes = (foreground && viewingBatch)
          || ((place.kind !== "room" || showsStages) && Date.now() - lastOperations.current > 20000);
        const updateAgent = watchAgent && Date.now() - last > 5500;
        // A new chat must not replace the page of history someone is reading.
        const incoming = !pages.before && signal.event !== seen.current;
        // Finishing, reopening or withdrawing a task writes no chat event.
        // Recheck just the visible inbox page, including older conversations.
        const checkHandoffs = watchHandoffs && (foreground || Date.now() - lastInbox.current >= 12000);
        if (expired || incoming || checkHandoffs || updateRoutes || updateAgent) {
          last = Date.now();
          const part = expired ? undefined : incoming ? signal.chat ? "inbox" : undefined
            : updateRoutes && !foreground ? "operations" : checkHandoffs ? "inbox"
            : updateRoutes ? "operations" : "agents";
          if (await refresh(pages, part) && incoming && !abort.aborted) seen.current = signal.event;
        }
      } catch { /* A temporary outage leaves the current selection intact. */ }
    }, focus.kind === "person" || watchAgent ? 4000 : 12000, !!watchedRole);
  }, [api, me, initial.accessRevision, initial.workspace.id, opening, denied, focus.kind, focus.id, viewingBatch, pages, refresh, leaveConversation, place.kind, watchAgent, watchedEvent, watchedRole, watchHandoffs, choosing, loadingInbox, work]);

  const invalidateTask = useCallback((reason: "access" | "task") => {
    if (reason === "access") setDenied(true);
    else if (!request.current && !sending.current) void refresh(pages);
  }, [pages, refresh]);

  function openInboxPage(next: Pages) {
    // Back and Refresh must target the requested conversation even if the
    // previous read is still running or this one fails.
    if (next.before) setReturnOffer(undefined);
    setPages(next);
    setLoadingInbox(true);
    void refresh(next, "inbox");
  }
  function navigate(nextPath: Focus[], handoff?: string) {
    if (sending.current) return;
    const next = nextPath.at(-1)!;
    if (notice?.batchId && notice.batchId !== next.id) setNotice(undefined);
    setReturnOffer(nextPath.length < path.length && (next.kind === "home" || next.kind === "inbox")
      ? focus.handoffId : undefined);
    if (next.kind !== "person" || next.id !== recovering.current?.peerId) recovering.current = undefined;
    selectedBatch.current = selectedLoad(index.company, next, selectedBatch.current);
    if (pages.receipts && next.id !== pages.receipts.batchId) setPages({ ...pages, receipts: undefined });
    selectedStage.current = next.kind === "stage" ? next : undefined;
    setTerm("");
    setOffer(handoff);
    setPath(nextPath);
    setPage(undefined);
    // Share only authorized work records. Searches, conversations and
    // unsubmitted handoff choices stay out of the address bar.
    const shareable = ["task", "delivery", "batch"];
    if (base && (shareable.includes(focus.kind) || shareable.includes(next.kind))) {
      const url = new URL(window.location.href);
      url.searchParams.delete("replyVersion");
      if (next.kind === "task") url.searchParams.set("action", next.id);
      else url.searchParams.delete("action");
      if (next.kind === "delivery" || next.kind === "batch") {
        url.searchParams.set("batchId", next.id);
        url.searchParams.set("flowPage", String(pages.flowPage));
      } else {
        url.searchParams.delete("batchId");
        url.searchParams.delete("flowPage");
      }
      window.history.replaceState(window.history.state, "", url);
    }
    if (panel.current) {
      panel.current.scrollTop = 0;
      const content = panel.current.parentElement;
      if (q) panel.current.focus({ preventScroll: true });
      if (q && content && panel.current.offsetWidth === content.clientWidth) {
        panel.current.scrollIntoView({ block: "nearest" });
      } else if (content && panel.current.offsetWidth === content.clientWidth && content.getBoundingClientRect().top < 0) {
        content.scrollIntoView({ block: "start" });
      }
    }
    const peerId = next.kind === "person" && next.id !== me && (pages.peerId || pages.before || data.inbox.nextBefore || loadingInbox)
      ? next.id : undefined;
    if (pages.before || pages.peerId !== peerId) openInboxPage({ ...pages, before: undefined, peerId });
  }
  // Keep the revision the sender saw, including when they inspect the
  // responsible role first or explicitly choose a replacement holder.
  const clientRequest = batch?.clientReplyAt ? { id: batch.id, version: batch.version } : focus.clientRequest;
  function go(kind: string, id = "", stage?: number) {
    if (kind === "handoff") {
      const item = data.inbox.items.find(m => m.id === id && m.recipientId === me && m.status === "pending");
      if (!item || sending.current) return;
      if (focus.kind === "person" && focus.id === item.senderId) {
        // Switching offers in this conversation keeps the draft, contact role and back target.
        setPath([...path.slice(0, -1), { ...focus, handoffId: item.id }]);
      } else {
        navigate([...path, { kind: "person", id: item.senderId, handoffId: item.id }]);
      }
      return;
    }
    const next = { kind, id, stage, clientRequest: kind === "role" && batch ? clientRequest : undefined };
    if (kind === "home") return navigate([home]);
    // Opening a person from search or history is independent of a role selection.
    const prior = path.findIndex(f => !f.viaRole && matches(f, next));
    const trail = ["receive", "create"].includes(focus.kind) ? path.slice(0, -1) : path;
    navigate(prior === -1 ? [...trail, next] : path.slice(0, prior + 1));
  }
  function contactHolder(role: Data["roles"][number], id: string) {
    const trail = focus.viaRole ? path.slice(0, -1) : path;
    navigate([...trail, { kind: "person", id, clientRequest, viaRole: { roleId: role.id, circleId: role.circleId } }]);
    requestAnimationFrame(() => focusRecovery(panel.current?.querySelector("h2") ?? panel.current));
  }
  async function pageWork(next: Pages) {
    const target = panel.current;
    if (await refresh(next, "operations") && target && target.contains(document.activeElement)) {
      target.focus({ preventScroll: true });
      target.scrollTop = 0;
      target.scrollIntoView({ block: "nearest" });
    }
  }
  async function changeReceipts(page?: number, holdPage?: number) {
    const receipts = page ? { batchId: focus.id, page, holdPage } : undefined;
    if (receipts && (!await refresh({ ...pages, receipts }, "operations") || selectedBatch.current !== focus.id)) return false;
    setPages(current => ({ ...current, receipts }));
    return true;
  }
  function back() {
    if (q) setTerm("");
    else if (path.length > 1) navigate(path.slice(0, -1));
  }
  function recoverHandoff(offerId: string, text: string, scope?: HandoffScope) {
    if (scope) {
      recovering.current = { offerId, peerId: focus.id };
      setData(previous => retireOffer(previous, offerId, scope));
    }
    // The next visibility check needs the directory as well as the inbox.
    fullRead.current = 0;
    setNotice({ handoff: offerId, error: true, stale: true, text });
  }
  async function refreshHandoff() {
    const offerId = notice?.handoff;
    if (!offerId || reading || busy || !await refresh(pages)) return;
    requestAnimationFrame(() => {
      const target = panel.current?.querySelector<HTMLElement>(`[data-handoff="${CSS.escape(offerId)}"] :is(button,a)`);
      focusRecovery(target ?? panel.current);
    });
  }
  function recoverBatch(id: string, text: string, label?: string) {
    setData(previous => retireBatch(previous, id));
    setNotice(undefined);
    setBatchRecovery({ id, text, label });
  }
  // A receipt or denial supersedes the cached assignment even if the next read fails.
  function forgetTask(id: string) {
    setData(previous => ({
      ...previous,
      actions: previous.actions.filter(action => action.id !== id),
      inbox: { ...previous.inbox, items: previous.inbox.items.filter(item => item.actionId !== id) },
    }));
  }
  const send: PanelProps["send"] = async (command, success) => {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    const batchId = typeof command.batchId === "string" ? command.batchId : undefined;
    const stepActionId = command.kind === "STEP" && typeof command.actionId === "string" ? command.actionId : undefined;
    const offerId = typeof command.offerId === "string" ? command.offerId : undefined;
    try {
      const kind = String(command.kind);
      let input = command;
      if (kind !== "COMPLETE" && kind !== "STEP" && !kind.startsWith("AGENT_")) {
        const payload = JSON.stringify(command);
        if (retry.current?.payload !== payload) retry.current = { payload, requestId: crypto.randomUUID() };
        input = { ...command, requestId: retry.current.requestId };
      }
      const response = await fetch(api, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memberId: me, command: input }),
        signal: batchId ? AbortSignal.timeout(60_000) : offerId || stepActionId ? AbortSignal.timeout(20_000) : undefined,
      });
      if (response.status === 401) {
        setDenied(true);
        return null;
      }
      const result = await response.json();
      const completionId = kind === "COMPLETE" && typeof command.actionId === "string" ? command.actionId : undefined;
      if (!response.ok) {
        const code = result.error?.code;
        if (code === "ROLE_CHANGED" && focus.viaRole) {
          const { roleId } = focus.viaRole;
          setData(previous => ({ ...previous, roles: previous.roles.filter(role => role.id !== roleId) }));
          await refresh(pages);
          return null;
        }
        if (offerId && (code === "OFFER_STALE" || (response.status === 404 && code === "NOT_FOUND"))) {
          // A peer can leave or rejoin while the viewer still has access.
          // Forget that thread and recheck the workspace without its peer filter.
          leaveConversation(focus.id);
          const text = work("handoffGone");
          if (await refresh(first)) setNotice({ text });
          else recoverHandoff(offerId, text);
          return null;
        }
        if ((completionId || stepActionId || batchId || offerId) && response.status >= 500) throw Error();
        // Replies do not change the directory's task revision. Re-read the
        // selected task immediately and keep its result draft for review.
        if (completionId && response.status === 409 && code === "SOURCE_CHANGED") {
          setTaskRefresh(previous => previous + 1);
          return null;
        }
        const needsRefresh = [403, 404, 409].includes(response.status);
        const changed = kind === "AGENT_REPLY" && needsRefresh && result.error?.code !== "BUDGET_EXCEEDED";
        const refreshed = needsRefresh && await refresh(pages);
        if (completionId && needsRefresh && !refreshed) forgetTask(completionId);
        if (stepActionId && needsRefresh && !refreshed) setTaskRefresh(previous => previous + 1);
        if (stepActionId && response.status === 409) {
          setNotice({ error: true, stale: true, text: work(refreshed ? "checkSteps" : "staleTask") });
          return null;
        }
        const workCommand = offerId || kind === "CHAT" || kind === "OFFER" || kind === "COMPLETE" || kind === "STEP";
        const errorMessage = workCommand && locale === "es"
          ? work(code === "OFFER_CLOSED" ? "closed" : code === "OFFER_PENDING" ? "duplicate"
            : code === "HANDOFF_TASK_UNAVAILABLE" ? "handoffGone" : code === "VERSION_CONFLICT" ? "staleTask"
            : needsRefresh ? "access" : "failedSave")
          : (kind === "resolve" || kind === "recordClientReply" || kind === "recordDeliveryProof" || (kind === "arrive" && needsRefresh)) && locale === "es"
          ? t(response.status === 403 ? "ownerOnly" : response.status === 404 ? "missingBatch"
            : response.status === 409 ? "changedBatch" : "verifyDecision")
          : result.error?.message;
        if (batchId && needsRefresh && !refreshed) {
          recoverBatch(batchId, errorMessage || "The batch or your access changed.");
          return null;
        }
        if (offerId && !refreshed && ["OFFER_CLOSED", "VERSION_CONFLICT", "HANDOFF_TASK_UNAVAILABLE"].includes(code)) {
          recoverHandoff(offerId, work("notSaved"),
            code === "HANDOFF_TASK_UNAVAILABLE" ? "task" : "assignment");
          return null;
        }
        // A denied reply can mean lost access. Never keep a private draft on an unverified screen.
        if ((changed || (offerId && response.status === 403)) && !refreshed) {
          setDenied(true);
          return null;
        }
        setNotice({ error: true, batchId: needsRefresh ? batchId : undefined, text: changed
          ? "This review changed or closed. Check the latest draft before replying."
          : errorMessage || "Couldn’t save. Refresh and check the current record." });
        return null;
      }
      if (stepActionId && result?.id !== stepActionId) throw Error();
      if (completionId && (result?.id !== completionId || result.status !== "COMPLETED")) throw Error();
      if (batchId && (result?.batchId !== batchId || typeof command.version !== "number"
        || result.version !== command.version + 1)) throw Error();
      retry.current = null;
      const next = kind === "createFlow" ? first : { ...pages, before: undefined, batchPage: ["expect", "receive", "arrive"].includes(kind) ? 1 : pages.batchPage };
      const offer = kind === "ACCEPT" && data.inbox.items.find(item => item.id === offerId && item.status === "pending");
      const task = offer && data.actions.find(a => a.id === offer.actionId && a.updatedAt === offer.actionUpdatedAt);
      const acceptance = offer && task && typeof result?.id === "string"
        ? { offerId: offer.id, receiptId: result.id, task } : undefined;
      const part = kind.startsWith("AGENT_") ? "agents" :
        acceptance || ["CHAT", "OFFER", "DECLINE", "WITHDRAW"].includes(kind) ? "inbox" :
        ["createFlow", "receive", "expect", "arrive", "reschedule", "advance", "hold", "resolve", "recordClientReply", "recordDeliveryProof"].includes(kind) ? "operations" : undefined;
      const refreshed = await refresh(next, part, acceptance);
      if (stepActionId && !refreshed) setTaskRefresh(previous => previous + 1);
      if (completionId) {
        if (!refreshed) {
          forgetTask(completionId);
          setNotice({ text: work("resultSaved"), stale: true });
        }
        return result;
      }
      if (!refreshed && batchId) {
        recoverBatch(batchId, success + ".", index.company.records.get(batchId)?.label);
        return result;
      }
      if (!refreshed && offerId) {
        recoverHandoff(offerId, success + ".", kind === "ACCEPT" ? "assignment" : "offer");
        return result;
      }
      setNotice(refreshed ? { text: success } : { text: success + (success.endsWith(".") ? " " : ". ") + work("reload"), error: true, stale: true });
      return result;
    } catch {
      // A lost reply may follow a committed write. Recheck before enabling another submission.
      if (offerId) {
        // The decision and assignment are atomic. Refresh both from the
        // latest page, even if the offer was opened from earlier messages.
        const latest = { ...pages, before: undefined };
        if (!await refresh(latest)) {
          setPages(latest);
          recoverHandoff(offerId, work("response"), command.kind === "ACCEPT" ? "assignment" : "offer");
        }
        return null;
      }
      if (batchId && typeof command.version === "number" && retry.current) {
        unconfirmed.current = { id: batchId, version: command.version, requestId: retry.current.requestId, success };
        if (!await refresh(pages, "operations")) {
          recoverBatch(batchId, t("unconfirmed"), index.company.records.get(batchId)?.label);
        }
        return null;
      }
      if (stepActionId) {
        // Never replay a step. Its response can disappear after the next
        // instruction has already changed. Recheck before restoring controls.
        const refreshed = await refresh(pages);
        setTaskRefresh(previous => previous + 1);
        setNotice({ error: true, stale: true, text: work(refreshed ? "checkSteps" : "verify") });
        return null;
      }
      if (command.kind === "COMPLETE") setTaskRefresh(previous => previous + 1);
      setNotice({ error: true, stale: true, text: work("verify") });
      return null;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  if (denied) return <WorkspaceAccessChanged />;
  const props = { data, focus, go, send, busy };
  const openOffer = data.inbox.items.some(i => i.recipientId === me && i.status === "pending");
  const isList = flat || !!q;
  const selection = focus.kind === "batch"
    ? { kind: "stage", id: place.id, stage: index.company.records.get(focus.id)?.stage } : focus;
  return <div className={s.root} onKeyDown={e => {
    if (e.key === "Escape" && !busy) { e.stopPropagation(); back(); }
    if (e.key === "/" && !(e.target as HTMLElement).closest("input,textarea,select")) { e.preventDefault(); search.current?.focus(); }
  }}>
    <header className={s.header}>
      <button className={s.brand} onClick={() => go("home")}><House size={21} /><span className={s.truncate}>{data.workspace.name}</span></button>
      <label className={s.search}>
        <Search size={17} />
        <input aria-label={t("search")} placeholder={t(data.flows.some(flow => flow.finish !== "complete") ? "lotHint" : "hint")} ref={search}
          value={term} onChange={e => setTerm(e.target.value)} onKeyDown={e => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || opening) return;
            if (lot) {
              if (!results.length) lookupButton.current?.click();
              return;
            }
            const match = keyboardMatch(results, q);
            if (match) go(match.kind, match.id);
          }} />
        {term && <button aria-label={t("clear")} onClick={() => setTerm("")}><X size={16} /></button>}
      </label>
      <button className={s.icon} title={t("refresh")} disabled={busy || reading} aria-label={t("refresh")} onClick={async () => {
        if (await refresh(pages)) setTaskRefresh(previous => previous + 1);
      }}><RefreshCw size={16} /></button>
      <button className={s.icon} title={t("messages")} aria-label={t("messages")} onClick={() => go("inbox")}>
        <Inbox size={19} />{openOffer && <span className={s.dot} />}</button>
      <button className={s.icon} title={t("mine")} aria-label={t("mine")} onClick={() => go("home")}>
        <SquareCheckBig size={18} /><span className={s.brief}>{t("mine")}</span></button>
      {!opening && <span className={s.avatar} title={data.viewer.name}>{data.viewer.name.split(" ").slice(0, 2).map(part => part[0]).join("")}</span>}
    </header>
    <div className={s.content}>
      <div className={s.map} data-company={!!company && !isList || undefined}>
        <div className={s.topbar}>
          <div className={s.crumb}>
            {place.kind !== "campus" || place.id || q || focus.kind !== "home" ? <>
              <button aria-label={t("organization")} onClick={() => go("home")}><House size={16} /></button>
              <ChevronRight size={14} />
              <span className={s.truncate}>{q ? t("results") : company ? t("map") : place.name}</span>
            </> : <span>{t("map")}</span>}
          </div>
          <Switch flat={isList} setFlat={value => { setFlat(value); setTerm(""); }} />
        </div>
        {isList ?
          <div className={s.flat} key={place.id + q}>
            {lot && base && <LotLookup base={base} workspaceId={data.workspace.id} memberId={me}
              code={lot} button={lookupButton} separateTab={focus.kind !== "home"} disabled={busy || opening} />}
            {q && (!lot || results.length > 0) && <p className={s.resultCount} role="status">{opening ? "Searching the map…" :
              results.length ? results.length + (results.length === 1 ? " match" : " matches") :
                "No matches here. Try a team’s purpose, a responsibility or a task title."}</p>}
            <Rows entries={q ? results : place.entries} focus={selection} go={go} size={30}
              empty={q ? null : <p>{opening ? "Waiting for the directory…" : "This space is empty."}</p>} />
          </div>
          : <View scene={company?.scene ?? sceneAt(data, place, entries)} entries={entries} lots={lotsAt(data, place)} go={go} focus={selection}
            page={current} pages={total} setPage={setPage}
            fallback={() => { setFlat(true); setNotice({ text: "3D is unavailable here. You can keep working in List." }); }} />}
      </div>
      <aside className={s.panel} ref={panel} tabIndex={-1} aria-label={t("details")} aria-busy={busy || reading}>
        {focus.kind !== "home" && <button ref={backButton} className={s.link} disabled={busy} onClick={back}><ArrowLeft size={15} />{t("back")}</button>}
        {loadingInbox && ["home", "inbox", "person"].includes(focus.kind) && (reading
          ? <small role="status">{work("checkingInbox")}</small>
          : <button disabled={busy} onClick={() => refresh(pages, "inbox")}><RefreshCw size={16} />{work("retryInbox")}</button>)}
        {notice?.handoff && <div className={s.warning}>
          <span role="alert">{notice.text} {work("failedRead")}</span>
          <button ref={retryButton} aria-disabled={reading || busy} onClick={refreshHandoff}>
            <RefreshCw size={16} />{reading ? t("refreshing") : work("refresh")}
          </button>
        </div>}
        {pendingBatch ? <div className={s.warning}>
          {pendingBatch.label && <h2>{pendingBatch.label}</h2>}
          <span role="alert">{pendingBatch.text} {notice?.error ? t("again") : t("batchFailed")}</span>
          <button ref={retryButton} aria-disabled={reading || busy}
            onClick={() => { if (!reading && !busy) void refresh(pages, "operations"); }}>
            <RefreshCw size={16} />{reading ? t("refreshing") : t("reload")}
          </button>
        </div> : opening ? <div className={s.stack}>
          <h2>{place.name}</h2>
          {reading ? <p role="status">{t("loading")}</p> : <>
            <p role="alert">{t("loadFailed")}</p>
            <button className={s.primary} onClick={() => refresh(pages)}>{t("retry")}</button>
          </>}
          {base && <a href={base + "/actions"}>{t("actions")}</a>}
        </div> : <>
          <Inspector api={api} flowPage={pages.flowPage} taskRefresh={taskRefresh} invalidateTask={invalidateTask}
            key={focus.viaRole ? "contact/" + focus.viaRole.roleId : entryKey(focus)} {...props} index={index} base={base} focusEnabled={focusEnabled}
            contactHolder={contactHolder} retryRole={() => void refresh(pages)}
            receiptPage={pages.receipts?.batchId === focus.id ? pages.receipts.page : undefined}
            changeReceipts={changeReceipts}
            offer={offer} returnOffer={returnOffer} directoryStatus={directoryReady ? "ready" : reading ? "checking" : "failed"}
            chooseColleague={open => {
              setOffer(open ? focus.id : undefined);
              if (open && (!directoryReady || Date.now() - fullRead.current > 20000)) void refresh(pages);
            }}
            handOver={id => {
              navigate([...path, { kind: "person", id }], focus.id);
              requestAnimationFrame(() => focusRecovery(panel.current?.querySelector("h2") ?? panel.current));
            }}
            loadingInbox={loadingInbox} history={!!pages.before} latest={() => openInboxPage({ ...pages, before: undefined })}
            older={() => { if (data.inbox.nextBefore) openInboxPage({ ...pages, before: data.inbox.nextBefore }); }} />
          <Pager label={t("flows")} page={pages.flowPage} more={data.hasMoreFlows} change={flowPage => {
            if (focus.kind === "role" || focus.kind === "circle") void pageWork({ ...first, flowPage });
            else { go("home"); void refresh({ ...first, flowPage }); }
          }} />
          <Pager label={place.kind === "studio" ? t("requests") : t("batches")} page={pages.batchPage} more={data.hasMoreBatches} change={batchPage => {
            if (focus.kind === "stage") void pageWork({ ...pages, batchPage });
            else {
              if (place.kind === "factory" || place.kind === "studio") go("flow", place.id);
              void refresh({ ...pages, batchPage });
            }
          }} />
        </>}
      </aside>
    </div>
    {notice && !notice.handoff && !pendingBatch && <div className={s.toast} role={notice.error ? "alert" : "status"}>
      {notice.text}<button aria-label={t("dismiss")} onClick={() => setNotice(undefined)}><X size={16} /></button>
    </div>}
  </div>;
}
