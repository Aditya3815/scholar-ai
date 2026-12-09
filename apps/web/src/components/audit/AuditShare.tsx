import { useEffect, useRef, useState } from "react";
import type { AuditShareReply, AuditShareRequest } from "@scholar/shared";
import { ApiError } from "../../lib/api/client";
import { endAuditShare, shareAuditReport } from "../../lib/audit-api";
import { SHARE } from "./copy";

const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/**
 * "Share": the one place the audit sends the draft's words to be kept (design 5.5). Nothing is sent before the person has read the line saying so and pressed the second button; the link is
 * shown once, and can be ended here at any time.
 */
export function AuditShare({ build }: { build: () => AuditShareRequest | null }) {
  const [step, setStep] = useState<"idle" | "confirm" | "making" | "made" | "ended">("idle");
  const [made, setMade] = useState<AuditShareReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (step === "made") field.current?.select();
  }, [step]);

  const make = async () => {
    const req = build();
    if (!req) return;
    setStep("making");
    setError(null);
    try {
      setMade(await shareAuditReport(req));
      setStep("made");
    } catch (e) {
      setError(e instanceof ApiError && e.type === "share_limit" ? SHARE.limit : SHARE.failed);
      setStep("confirm");
    }
  };
  const end = async () => {
    if (!made) return;
    try {
      await endAuditShare(made.id);
      setMade(null);
      setStep("ended");
    } catch {
      setError(SHARE.failed);
    }
  };
  const url = made ? `${location.origin}/s/a/${made.token}` : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      field.current?.select();
    }
  };

  return (
    <section className="card audit-share" aria-label={SHARE.button}>
      {(step === "idle" || step === "ended") && (
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setStep("confirm")}>{SHARE.button}</button>
          {step === "ended" && <p className="audit-note" role="status">{SHARE.ended}</p>}
        </>
      )}
      {(step === "confirm" || step === "making") && (
        <>
          <p className="audit-share-warn"><strong>{SHARE.warn}</strong></p>
          <p className="audit-note">{SHARE.limits}</p>
          {error && <p className="audit-error" role="alert">{error}</p>}
          <div className="audit-actions">
            <button type="button" className="btn btn-primary" disabled={step === "making"} onClick={() => void make()}>{step === "making" ? SHARE.creating : SHARE.make}</button>
            <button type="button" className="btn btn-ghost" disabled={step === "making"} onClick={() => setStep("idle")}>{SHARE.cancel}</button>
          </div>
        </>
      )}
      {step === "made" && made && (
        <>
          <p className="audit-share-ready" role="status">{SHARE.ready}</p>
          <label className="vin-label" htmlFor="audit-share-url">{SHARE.linkLabel}</label>
          <input id="audit-share-url" ref={field} className="audit-share-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <p className="audit-note">{SHARE.expires(dayOf(made.expiresAt))}</p>
          {error && <p className="audit-error" role="alert">{error}</p>}
          <div className="audit-actions">
            <button type="button" className="btn btn-primary" onClick={() => void copy()}>{copied ? SHARE.copied : SHARE.copy}</button>
            <button type="button" className="btn btn-ghost" onClick={() => void end()}>{SHARE.end}</button>
          </div>
        </>
      )}
    </section>
  );
}
