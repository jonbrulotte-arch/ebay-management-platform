import { describe, expect, it } from 'vitest';
import { GraphMailer, parseRecipients } from './graph';

describe('parseRecipients', () => {
  it('splits on commas, semicolons and whitespace, dedupes, and flags bad entries', () => {
    expect(parseRecipients('a@x.com, b@y.org;\nA@X.com  nope  c@z.io')).toEqual({
      valid: ['a@x.com', 'b@y.org', 'c@z.io'],
      invalid: ['nope'],
    });
  });
});

describe('GraphMailer', () => {
  it('gets an app token, then posts sendMail with base64 attachments', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('login.microsoftonline.com')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
      }
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    const m = new GraphMailer({
      tenantId: 't',
      clientId: 'c',
      clientSecret: 's',
      sender: 'reports@example.com',
      fetch: fake,
    });
    await m.send({
      to: ['a@x.com'],
      subject: 'Hi',
      html: '<p>x</p>',
      attachments: [{ name: 'r.csv', contentType: 'text/csv', content: 'a,b\n' }],
    });
    await m.send({ to: ['a@x.com'], subject: 'Again', html: '' });

    expect(calls.filter((c) => c.url.includes('login')).length).toBe(1); // token cached
    const send = calls[1]!;
    expect(send.url).toBe('https://graph.microsoft.com/v1.0/users/reports%40example.com/sendMail');
    expect((send.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    const body = JSON.parse(send.init.body as string);
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: 'a@x.com' } }]);
    expect(body.message.attachments[0]).toMatchObject({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: 'r.csv',
      contentBytes: Buffer.from('a,b\n').toString('base64'),
    });
  });

  it('surfaces the Graph error message', async () => {
    const fake = (async (url: string) =>
      url.includes('login')
        ? new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }))
        : new Response(
            JSON.stringify({ error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } }),
            { status: 403 },
          )) as unknown as typeof fetch;
    const m = new GraphMailer({
      tenantId: 't',
      clientId: 'c',
      clientSecret: 's',
      sender: 'r@x.com',
      fetch: fake,
    });
    await expect(m.send({ to: ['a@x.com'], subject: 's', html: '' })).rejects.toThrow(
      'HTTP 403): ErrorAccessDenied: Access is denied.',
    );
  });
});
