const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

class PasswordResetEmailError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function getEmailConfiguration() {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM;
    const appBaseUrl = process.env.APP_BASE_URL;

    if (!apiKey || !from || !appBaseUrl) {
        throw new PasswordResetEmailError(
            503,
            'Password reset email delivery is not configured. Add RESEND_API_KEY, EMAIL_FROM, and APP_BASE_URL to the Vercel project.'
        );
    }

    let appUrl;
    try {
        appUrl = new URL(appBaseUrl);
    } catch {
        throw new PasswordResetEmailError(503, 'Password reset email configuration is invalid.');
    }

    if (appUrl.protocol !== 'https:') {
        throw new PasswordResetEmailError(503, 'APP_BASE_URL must use HTTPS.');
    }

    return { apiKey, from, appUrl };
}

function validatePasswordResetEmailConfig() {
    getEmailConfiguration();
}

async function sendPasswordResetEmail(email, token) {
    const { apiKey, from, appUrl } = getEmailConfiguration();
    const resetUrl = new URL('/Front-end/pages/reset-password.html', appUrl);
    resetUrl.searchParams.set('token', token);

    const text = [
        'We received a request to reset your TravelX password.',
        '',
        `Use this link within 30 minutes: ${resetUrl.href}`,
        '',
        'If you did not request this, you can ignore this email.'
    ].join('\n');
    const html = [
        '<p>We received a request to reset your TravelX password.</p>',
        `<p><a href="${resetUrl.href}">Reset your password</a></p>`,
        '<p>This link expires in 30 minutes. If you did not request this, you can ignore this email.</p>'
    ].join('');

    let response;
    try {
        response = await fetch(RESEND_EMAILS_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Idempotency-Key': token
            },
            body: JSON.stringify({
                from,
                to: [email],
                subject: 'Reset your TravelX password',
                html,
                text
            })
        });
    } catch (error) {
        console.error('Resend password reset request failed:', error.message);
        throw new PasswordResetEmailError(502, 'Could not send the password reset email. Please try again later.');
    }

    if (!response.ok) {
        console.error(`Resend password reset request returned HTTP ${response.status}.`);
        throw new PasswordResetEmailError(502, 'Could not send the password reset email. Please try again later.');
    }
}

module.exports = {
    PasswordResetEmailError,
    sendPasswordResetEmail,
    validatePasswordResetEmailConfig
};
