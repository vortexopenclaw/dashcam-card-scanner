// SPDX-License-Identifier: AGPL-3.0-only
/** Static user messages only: never echo raw bridge/server errors or private data. */
const messages: Record<string, string> = {
  'submission:network_timeout': 'The submission timed out. Your report is still here; you can safely retry.',
  'submission:network_unavailable': 'Could not reach the submission service. Check your connection and try again.',
  'submission:rate_limited': 'The submission service has received too many requests. Please try again later.',
  'submission:storage_capacity': 'The submission inbox is full. Your report is still here; please try again after space is cleared.',
  'submission:invalid_report': 'The service could not accept this report format. Check for an app update before retrying.',
  'submission:service_unavailable': 'The submission service is temporarily unavailable. Your report is still here; please try again later.',
  'submission:service_rejected': 'The submission service rejected the request. Your report is still here; check for an app update before retrying.',
  'submission:receipt_unconfirmed': 'The service did not return a matching confirmation. Your report may have arrived; you can safely retry.',
};
// Exact native validation text only; anything else keeps the generic message.
const prepareMessages: Record<string, string> = {
  'Remove empty configuration groups or assign samples to them.': 'A recording setup has no clips assigned. Open “Sample details and setup assignment” to assign them, or remove that setup.',
  'Each sample can belong to exactly one configuration group.': 'Some clip assignments are out of date. Check “Sample details and setup assignment”, then click Submit again.',
  'Invalid configuration setting or owner capture cadence.': 'Check each recording setup. Firmware can use only letters, numbers, spaces, dots, underscores, and hyphens (32 characters at most).',
  'Choose the owner-reported channel count (1–8).': 'Choose the channel count, then click Submit again.',
  'Setting labels require 1–80 ASCII letters/numbers, spaces, ()-_+&/; custom other requires a label.': 'Custom setting descriptions can use only letters, numbers, spaces, and ( ) - _ + & / (80 characters at most).',
  'DashCamTalk username must be 1–40 ASCII letters/numbers, spaces, dot, underscore or hyphen, starting and ending alphanumeric.': 'Check your DashCamTalk username in Settings. It can use letters, numbers, spaces, dots, underscores, and hyphens, and must start and end with a letter or number.',
  'Finish a nonempty scan before preparing a review.': 'Finish scanning the card, then click Submit again.',
  ...Object.fromEntries(['Manufacturer', 'Model', 'Channel setup', 'Firmware'].map(name => [`${name} is missing, too long, or contains control characters.`, `${name} is missing or too long. Check it, then click Submit again.`])),
};
export function submissionErrorMessage(error: unknown, phase: 'prepare' | 'submit'): string {
  const code = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  if (Object.hasOwn(messages, code)) return messages[code];
  const legacy = /^Intake rejected submission \(HTTP (\d{3})\)\. Retry the same prepared report later\.$/.exec(code);
  if (legacy) {
    const status = Number(legacy[1]);
    return messages[status === 429 ? 'submission:rate_limited' : status >= 500 ? 'submission:service_unavailable' : [400, 413, 422].includes(status) ? 'submission:invalid_report' : 'submission:service_rejected'];
  }
  if (phase === 'prepare' && Object.hasOwn(prepareMessages, code)) return prepareMessages[code];
  if (phase === 'prepare') return 'Could not prepare this report. Check the camera and recording settings, then click Submit again.';
  return 'Unable to confirm submission. Your report may have arrived; you can safely retry.';
}
