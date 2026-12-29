"use client";

import { useTranslations } from "next-intl";
import { ArrowUpRight, Search } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import type { readWorldLot } from "@corgtex/domain";
import { lotReference, parseLotReference } from "./lot-reference";
import s from "./lot-reference.module.css";

type Props = {
  workspaceId: string; memberId: string; base: string;
  code?: string; button?: Ref<HTMLButtonElement>; separateTab?: boolean; disabled?: boolean;
};
type Status = "checkingLot" | "invalidLot" | "unknownLot" | "ambiguousLot" | "retryLot";

export function LotLookup({ workspaceId, memberId, base, code, button, separateTab, disabled }: Props) {
  const t = useTranslations("world");
  const [status, setStatus] = useState<Status>();
  const [link, setLink] = useState<string>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function clear() {
    request.current?.abort();
    setLink(undefined);
    setStatus(undefined);
  }

  async function find(value: string) {
    clear();
    const ref = parseLotReference(value);
    if (!ref) return setStatus("invalidLot");
    const controller = new AbortController();
    request.current = controller;
    setStatus("checkingLot");
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/world?lot=${ref.code}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]), cache: "no-store", redirect: "error",
      });
      if (controller.signal.aborted) return;
      if ([401, 403, 404].includes(response.status)) return setStatus("unknownLot");
      if (!response.ok) throw new Error();
      const result: Awaited<ReturnType<typeof readWorldLot>> = await response.json();
      if (controller.signal.aborted) return;
      const { match } = result;
      if (result.memberId !== memberId || result.workspaceId !== workspaceId) return setStatus("unknownLot");
      if (result.ambiguous) return setStatus("ambiguousLot");
      if (!match || lotReference(match.batchId) !== ref.code) return setStatus("unknownLot");
      const href = base + "/world?batchId=" + encodeURIComponent(match.batchId) + "&flowPage=" + match.flowPage;
      if (!separateTab) return window.location.assign(href);
      setStatus(undefined);
      setLink(href);
    } catch {
      if (!controller.signal.aborted) setStatus("retryLot");
    }
  }

  const pending = status === "checkingLot";
  const feedback = <div role="status">
    {status && t(status)}
    {link && <a href={link} target="_blank" rel="noopener noreferrer">
      {t("openLotTab", { code: code ?? "" })} <ArrowUpRight size={16} aria-hidden />
    </a>}
  </div>;
  if (code) return <div className={s.lookup}>
    <button type="button" ref={button} disabled={disabled || pending} onClick={() => void find(code)}>
      <Search size={16} aria-hidden />{t("findLotCode", { code })}
    </button>
    {feedback}
  </div>;

  return <details className={s.lookup} onToggle={event => { if (!event.currentTarget.open) clear(); }}>
    <summary>{t("findLot")}</summary>
    <form onSubmit={event => {
      event.preventDefault();
      void find(String(new FormData(event.currentTarget).get("ref")));
    }}>
      <label>{t("lotReference")}
        <input name="ref" dir="ltr" placeholder="PCDE-0SA1-Y8W2" autoComplete="off" spellCheck={false}
          autoCapitalize="characters" required maxLength={32} onChange={clear} />
      </label>
      <button type="submit" disabled={pending}><Search size={16} aria-hidden />{t("findLot")}</button>
    </form>
    {feedback}
  </details>;
}
