/**
 * Send mail through Microsoft Graph `sendMail` with an app registration (client credentials).
 *
 * The Entra ID app needs the Mail.Send *application* permission with admin consent. Limit which
 * mailboxes it may send as with an Exchange application access policy (see docs/DEPLOY.md).
 */

export interface GraphMailerOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** Mailbox to send as (UPN or object ID), e.g. reports@example.com. */
  sender: string;
  fetch?: typeof fetch;
}

export interface MailAttachment {
  name: string;
  contentType: string;
  content: string | Uint8Array;
}

export interface MailMessage {
  to: string[];
  subject: string;
  html: string;
  attachments?: MailAttachment[];
}

/** Graph rejects sendMail requests over 4 MB; stay safely below that (base64 adds a third). */
export const MAX_ATTACHMENT_BYTES = 2_900_000;

export class GraphMailError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = 'GraphMailError';
  }
}

const GRAPH = 'https://graph.microsoft.com/v1.0';

export class GraphMailer {
  private readonly f: typeof fetch;
  private token?: { value: string; expiresAt: number };

  constructor(private readonly opts: GraphMailerOptions) {
    this.f = opts.fetch ?? fetch;
  }

  get sender(): string {
    return this.opts.sender;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await this.f(
      `https://login.microsoftonline.com/${encodeURIComponent(this.opts.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.opts.clientId,
          client_secret: this.opts.clientSecret,
          scope: 'https://graph.microsoft.com/.default',
          grant_type: 'client_credentials',
        }),
      },
    );
    const text = await res.text();
    if (!res.ok) {
      throw new GraphMailError(
        `Microsoft sign-in failed (HTTP ${res.status}): ${describeError(text)}`,
        res.status,
        text,
      );
    }
    const json = JSON.parse(text) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }

  async send(message: MailMessage): Promise<void> {
    if (message.to.length === 0) throw new Error('No recipients');
    const attachments = (message.attachments ?? []).map((a) => {
      const bytes = typeof a.content === 'string' ? new TextEncoder().encode(a.content) : a.content;
      return { name: a.name, contentType: a.contentType, bytes };
    });
    const total = attachments.reduce((n, a) => n + a.bytes.byteLength, 0);
    if (total > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachments total ${total} bytes; Microsoft Graph sendMail is limited to about 3 MB`,
      );
    }

    const res = await this.f(`${GRAPH}/users/${encodeURIComponent(this.opts.sender)}/sendMail`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await this.accessToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          subject: message.subject,
          body: { contentType: 'HTML', content: message.html },
          toRecipients: message.to.map((address) => ({ emailAddress: { address } })),
          attachments: attachments.map((a) => ({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: a.name,
            contentType: a.contentType,
            contentBytes: Buffer.from(a.bytes).toString('base64'),
          })),
        },
        saveToSentItems: true,
      }),
    });
    if (res.status !== 202) {
      const text = await res.text();
      throw new GraphMailError(
        `Microsoft Graph sendMail failed (HTTP ${res.status}): ${describeError(text)}`,
        res.status,
        text,
      );
    }
  }
}

/** Pull the human-readable part out of an Entra ID or Graph error body. */
function describeError(body: string): string {
  try {
    const j = JSON.parse(body) as {
      error?: string | { code?: string; message?: string };
      error_description?: string;
    };
    if (typeof j.error === 'object' && j.error) {
      return [j.error.code, j.error.message].filter(Boolean).join(': ');
    }
    if (j.error) return [j.error, j.error_description?.split('\r\n')[0]].filter(Boolean).join(': ');
  } catch {
    // not JSON
  }
  return body.slice(0, 300);
}

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Split a comma/semicolon/newline-separated list into valid addresses; report the invalid ones. */
export function parseRecipients(input: string): { valid: string[]; invalid: string[] } {
  const parts = input
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    if (!EMAIL.test(p)) invalid.push(p);
    else if (!valid.some((v) => v.toLowerCase() === p.toLowerCase())) valid.push(p);
  }
  return { valid, invalid };
}
