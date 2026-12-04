CREATE TABLE IF NOT EXISTS public.newsletter_subscribers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    source text NOT NULL DEFAULT 'website',
    subscribed_at timestamptz NOT NULL DEFAULT now(),
    unsubscribed_at timestamptz,
    CONSTRAINT newsletter_unsubscribe_state CHECK (
        (is_active AND unsubscribed_at IS NULL)
        OR (NOT is_active AND unsubscribed_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS newsletter_subscribers_email_lower_uq
    ON public.newsletter_subscribers (lower(email));
