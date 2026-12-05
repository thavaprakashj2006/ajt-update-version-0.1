// Sends email through SMTP (any provider: Gmail app password, Brevo, Resend SMTP, Mailgun...). Without SMTP_HOST the message is only printed to the server log.
let transport;
export const mailConfigured = () => !!process.env.SMTP_HOST;
export async function sendMail({ to, subject, text, html }) {
  if (!mailConfigured()) { console.log(`\n[email not configured] To: ${to}\nSubject: ${subject}\n${text}\n`); return { sent: false }; }
  if (!transport) {
    const { default: nodemailer } = await import('nodemailer');
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587, secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
    });
  }
  await transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text, html });
  return { sent: true };
}
