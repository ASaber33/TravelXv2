CREATE TABLE IF NOT EXISTS travelxv2_auth_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    users jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(users) = 'array'),
    reset_tokens jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(reset_tokens) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO travelxv2_auth_state (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;
