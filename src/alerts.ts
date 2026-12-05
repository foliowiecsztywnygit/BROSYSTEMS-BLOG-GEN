import nodemailer, { Transporter } from 'nodemailer';

let cachedTransporter: Transporter | null = null;
let warnedMissingConfig = false;

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const to = process.env.ALERT_EMAIL_TO?.trim();

  if (!host || !user || !pass || !to) {
    if (!warnedMissingConfig) {
      warnedMissingConfig = true;
      console.warn(
        '[Alerts] Email alerts disabled — set SMTP_HOST, SMTP_USER, SMTP_PASS, and ALERT_EMAIL_TO to enable email notifications.'
      );
    }
    return null;
  }

  const port = Number(process.env.SMTP_PORT || '587');
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const from = process.env.ALERT_EMAIL_FROM?.trim() || `BROSYSTEMS Blog Engine <${user}>`;

  return { host, port, secure, user, pass, from, to };
}

function getTransporter(cfg: SmtpConfig): Transporter {
  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 20_000,
    });
  }
  return cachedTransporter;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendEmail(subject: string, text: string, html: string): Promise<boolean> {
  const cfg = getSmtpConfig();
  if (!cfg) return false;

  try {
    const transporter = getTransporter(cfg);
    await transporter.sendMail({
      from: cfg.from,
      to: cfg.to,
      subject,
      text,
      html,
    });
    console.log(`[Alerts] Sent email: "${subject}" -> ${cfg.to}`);
    return true;
  } catch (err: any) {
    console.error(`[Alerts] Failed to send email "${subject}":`, err?.message || err);
    return false;
  }
}

export async function sendErrorAlert(params: {
  clientId: string;
  stage: string;
  errorMessage: string;
  details?: string[];
  willRetry?: boolean;
}): Promise<void> {
  const { clientId, stage, errorMessage, details = [], willRetry = false } = params;
  const subject = `[ALERT][BLOG-GEN] Błąd dla "${clientId}" (${stage})`;

  const retryLine = willRetry
    ? 'Zaplanowano 1 automatyczne ponowienie za godzinę.'
    : 'Zadanie NIE zostanie automatycznie ponowione — wymaga sprawdzenia.';

  const textLines = [
    `Klient: ${clientId}`,
    `Etap: ${stage}`,
    `Czas (UTC): ${new Date().toISOString()}`,
    `Błąd: ${errorMessage}`,
    retryLine,
    ...(details.length > 0 ? ['', 'Szczegóły:', ...details.map((d) => `- ${d}`)] : []),
  ];

  const html = `
    <div style="font-family: Arial, sans-serif; line-height: 1.5; color: #111;">
      <h2 style="color: #b91c1c;">Błąd generatora blogów: ${escapeHtml(clientId)}</h2>
      <p><strong>Etap:</strong> ${escapeHtml(stage)}<br/>
      <strong>Czas (UTC):</strong> ${escapeHtml(new Date().toISOString())}<br/>
      <strong>Status:</strong> ${escapeHtml(retryLine)}</p>
      <div style="background: #fef2f2; border: 1px solid #fecaca; padding: 12px; border-radius: 6px; margin: 12px 0;">
        <strong>Komunikat błędu:</strong><br/>
        <code style="white-space: pre-wrap;">${escapeHtml(errorMessage)}</code>
      </div>
      ${
        details.length > 0
          ? `<h3>Szczegóły</h3><ul>${details.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
          : ''
      }
    </div>
  `;

  await sendEmail(subject, textLines.join('\n'), html);
}

export async function sendPrReadyNotification(params: {
  clientId: string;
  title: string;
  slug: string;
  primaryKeyword: string;
  prUrl: string;
  wordCount: number;
  warnings: string[];
  sources: string[];
}): Promise<void> {
  if (process.env.ALERT_ON_PR === 'false') {
    return;
  }

  const { clientId, title, slug, primaryKeyword, prUrl, wordCount, warnings, sources } = params;
  const subject = `[PR do akceptacji][${clientId}] ${title}`;

  const textLines = [
    `Nowy artykuł czeka na akceptację (Pull Request):`,
    `Klient: ${clientId}`,
    `Tytuł: ${title}`,
    `Slug: ${slug}`,
    `Główna fraza: ${primaryKeyword}`,
    `Długość: ${wordCount} słów`,
    `Link do PR: ${prUrl}`,
    ...(warnings.length > 0 ? ['', 'Ostrzeżenia QA:', ...warnings.map((w) => `- ${w}`)] : []),
    ...(sources.length > 0 ? ['', 'Źródła (web search):', ...sources.map((s) => `- ${s}`)] : []),
  ];

  const html = `
    <div style="font-family: Arial, sans-serif; line-height: 1.5; color: #111;">
      <h2 style="color: #1d4ed8;">Nowy artykuł czeka na Twój akcept (PR)</h2>
      <p>
        <strong>Klient:</strong> ${escapeHtml(clientId)}<br/>
        <strong>Tytuł:</strong> ${escapeHtml(title)}<br/>
        <strong>Slug:</strong> <code>${escapeHtml(slug)}</code><br/>
        <strong>Główna fraza SEO:</strong> ${escapeHtml(primaryKeyword)}<br/>
        <strong>Długość:</strong> ${wordCount} słów
      </p>
      <p>
        <a href="${escapeHtml(prUrl)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold;">
          Otwórz Pull Request na GitHubie →
        </a>
      </p>
      ${
        warnings.length > 0
          ? `<h3>Ostrzeżenia QA</h3><ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
          : '<p style="color:#15803d;"><strong>Quality Gate:</strong> Wszystkie testy przeszły bez ostrzeżeń.</p>'
      }
      ${
        sources.length > 0
          ? `<h3>Źródła użyte podczas researchu</h3><ul>${sources.map((s) => `<li><a href="${escapeHtml(s)}">${escapeHtml(s)}</a></li>`).join('')}</ul>`
          : ''
      }
    </div>
  `;

  await sendEmail(subject, textLines.join('\n'), html);
}

export async function sendWatchdogAlert(stuckJobClientId: string, stuckMinutes: number): Promise<void> {
  await sendErrorAlert({
    clientId: stuckJobClientId,
    stage: 'queue-watchdog',
    errorMessage: `Kolejka zadań utknęła na kliencie "${stuckJobClientId}" od ${stuckMinutes} min. Endpoint /health zwraca teraz HTTP 500, aby Coolify zrestartował kontener.`,
    willRetry: false,
  });
}
