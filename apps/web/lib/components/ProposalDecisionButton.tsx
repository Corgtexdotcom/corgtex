"use client";

import { useState, useTransition } from "react";

export function ProposalDecisionButton({
  action,
  workspaceId,
  flowId,
  expectedProposalUpdatedAt,
  choice,
  label,
  selected,
  className,
  errorLabel,
}: {
  action: (formData: FormData) => Promise<{ status: "saved" | "changed" }>;
  workspaceId: string;
  flowId: string;
  expectedProposalUpdatedAt: string;
  choice: string;
  label: string;
  selected: boolean;
  className: string;
  errorLabel: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    setError(null);
    const formData = new FormData();
    formData.set("workspaceId", workspaceId);
    formData.set("flowId", flowId);
    formData.set("expectedProposalUpdatedAt", expectedProposalUpdatedAt);
    formData.set("choice", choice);
    startTransition(async () => {
      try {
        const result = await action(formData);
        if (result.status === "changed") setError(errorLabel);
      } catch {
        setError(errorLabel);
      }
    });
  };

  return (
    <span>
      <button type="button" className={selected ? "primary small" : className} disabled={pending} onClick={submit}>
        {label}
      </button>
      {error && <span role="alert" className="form-message form-message-error">{error}</span>}
    </span>
  );
}
