const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

class EmailDeliveryError extends Error {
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
        throw new EmailDeliveryError(
            503,
            'Email delivery is not configured. Add RESEND_API_KEY, EMAIL_FROM, and APP_BASE_URL to the Vercel project.'
        );
    }

    let appUrl;
    try {
        appUrl = new URL(appBaseUrl);
    } catch {
        throw new EmailDeliveryError(503, 'Email delivery configuration is invalid.');
    }

    if (appUrl.protocol !== 'https:') {
        throw new EmailDeliveryError(503, 'APP_BASE_URL must use HTTPS.');
    }

    return { apiKey, from, appUrl };
}

function validateEmailConfiguration() {
    getEmailConfiguration();
}

async function sendEmail({ to, subject, html, text, idempotencyKey, description }) {
    const { apiKey, from } = getEmailConfiguration();

    let response;
    try {
        response = await fetch(RESEND_EMAILS_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Idempotency-Key': idempotencyKey
            },
            body: JSON.stringify({ from, to: [to], subject, html, text })
        });
    } catch (error) {
        console.error(`Resend ${description} email request failed:`, error.message);
        throw new EmailDeliveryError(502, `Could not send the ${description} email. Please try again later.`);
    }

    if (!response.ok) {
        console.error(`Resend ${description} email request returned HTTP ${response.status}.`);
        throw new EmailDeliveryError(502, `Could not send the ${description} email. Please try again later.`);
    }
}

async function sendPasswordResetEmail(email, token) {
    const { appUrl } = getEmailConfiguration();
    const resetUrl = new URL('/Front-end/pages/reset-password.html', appUrl);
    resetUrl.searchParams.set('token', token);

    await sendEmail({
        to: email,
        subject: 'Reset your TravelX password',
        html: [
            '<p>We received a request to reset your TravelX password.</p>',
            `<p><a href="${resetUrl.href}">Reset your password</a></p>`,
            '<p>This link expires in 30 minutes. If you did not request this, you can ignore this email.</p>'
        ].join(''),
        text: [
            'We received a request to reset your TravelX password.',
            '',
            `Use this link within 30 minutes: ${resetUrl.href}`,
            '',
            'If you did not request this, you can ignore this email.'
        ].join('\n'),
        idempotencyKey: token,
        description: 'password reset'
    });
}

async function sendNewsletterWelcomeEmail(email, requestId) {
    await sendEmail({
        to: email,
        subject: 'Welcome to TravelX',
        html: [
            '<h1>Welcome to TravelX</h1>',
            '<p>Thanks for subscribing. We’ll send you thoughtful travel inspiration, exclusive journeys, and carefully selected experiences.</p>',
            '<p>We’re glad you’re here.</p>'
        ].join(''),
        text: [
            'Welcome to TravelX!',
            '',
            'Thanks for subscribing. We’ll send you thoughtful travel inspiration, exclusive journeys, and carefully selected experiences.',
            '',
            'We’re glad you’re here.'
        ].join('\n'),
        idempotencyKey: `newsletter-welcome/${requestId}`,
        description: 'newsletter welcome'
    });
}

module.exports = {
    EmailDeliveryError,
    sendPasswordResetEmail,
    sendNewsletterWelcomeEmail,
    validateEmailConfiguration
};
