ALTER TABLE chat_participant ADD COLUMN participation_id uuid NOT NULL DEFAULT gen_random_uuid();
