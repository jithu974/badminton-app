import { ServiceError } from "./errors";

export const SWISH_QR_ENDPOINT =
  "https://mpc.getswish.net/qrg-swish/api/v1/prefilled";
export const SWISH_MAX_MESSAGE_LENGTH = 50;

export interface SwishPaymentInput {
  payee: string;
  amountOre: number;
  message: string;
}

export interface SwishFallback {
  phone: string;
  amountOre: number;
  amountSek: string;
  message: string;
  copyText: string;
}

export function normalizeSwishPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-().]/g, "");
  let normalized = cleaned;

  if (normalized.startsWith("+46")) {
    normalized = `0${normalized.slice(3)}`;
  } else if (normalized.startsWith("0046")) {
    normalized = `0${normalized.slice(4)}`;
  } else if (normalized.startsWith("46") && /^467[0-9]{8}$/.test(normalized)) {
    normalized = `0${normalized.slice(2)}`;
  }

  if (!/^07[0-9]{8}$/.test(normalized)) {
    throw new ServiceError(
      "INVALID_SWISH_PHONE",
      400,
      "Invalid Swedish mobile phone number for Swish (expected 07XXXXXXXX)",
    );
  }

  return normalized;
}

export function formatOreForSwish(amountOre: number): string {
  if (!Number.isSafeInteger(amountOre) || amountOre <= 0) {
    throw new ServiceError(
      "INVALID_SWISH_AMOUNT",
      400,
      "Swish amount must be a positive integer in öre",
    );
  }

  const kronor = Math.floor(amountOre / 100);
  const ore = amountOre % 100;

  if (ore === 0) {
    return String(kronor);
  }

  return `${kronor}.${String(ore).padStart(2, "0")}`;
}

export function truncateSwishMessage(message: string): string {
  return Array.from(message.trim())
    .slice(0, SWISH_MAX_MESSAGE_LENGTH)
    .join("");
}

export function buildSwishPaymentUri(input: SwishPaymentInput): string {
  const phone = normalizeSwishPhone(input.payee);
  const amountSek = formatOreForSwish(input.amountOre);
  const message = truncateSwishMessage(input.message);

  const payload = {
    version: 1,
    payee: { value: phone, editable: false },
    amount: { value: Number(amountSek), editable: false },
    message: { value: message, editable: false },
  };

  return `swish://payment?data=${encodeURIComponent(JSON.stringify(payload))}`;
}

export function buildSwishFallback(input: SwishPaymentInput): SwishFallback {
  const phone = normalizeSwishPhone(input.payee);
  const amountSek = formatOreForSwish(input.amountOre);
  const message = truncateSwishMessage(input.message);

  return {
    phone,
    amountOre: input.amountOre,
    amountSek,
    message,
    copyText: `Swish ${amountSek} kr to ${phone}${message ? ` (${message})` : ""}`,
  };
}

export async function requestSwishQrSvg(
  input: SwishPaymentInput,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const phone = normalizeSwishPhone(input.payee);
  const amountSek = formatOreForSwish(input.amountOre);
  const message = truncateSwishMessage(input.message);

  const response = await fetchImpl(SWISH_QR_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      format: "svg",
      payee: { value: phone, editable: false },
      amount: { value: Number(amountSek), editable: false },
      message: { value: message, editable: false },
    }),
  });

  if (!response.ok) {
    throw new ServiceError(
      "SWISH_QR_FAILED",
      502,
      `Swish QR service returned HTTP ${response.status}`,
    );
  }

  const svg = await response.text();
  if (!svg.includes("<svg")) {
    throw new ServiceError(
      "SWISH_QR_INVALID",
      502,
      "Swish QR service did not return a valid SVG payload",
    );
  }

  return svg;
}
