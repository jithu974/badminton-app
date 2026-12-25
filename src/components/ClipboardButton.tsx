"use client";

import { useState } from "react";
import { copyToClipboard } from "@/lib/format";

interface ClipboardButtonProps {
  text: string;
  label: string;
  copiedLabel?: string;
  className?: string;
}

export function ClipboardButton({
  text,
  label,
  copiedLabel = "Copied!",
  className = "",
}: ClipboardButtonProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={className}
    >
      {copied ? copiedLabel : label}
    </button>
  );
}
