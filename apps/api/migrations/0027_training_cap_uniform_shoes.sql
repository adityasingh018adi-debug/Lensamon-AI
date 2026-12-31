-- 0027 Teach AI also asks about a cap, the uniform and shoes. Only adds: older marks stay, with these three empty.
ALTER TABLE training_samples
  ADD COLUMN cap     text CHECK (cap IN ('yes', 'no', 'not_visible')),
  ADD COLUMN uniform text CHECK (uniform IN ('yes', 'no', 'not_visible')),
  ADD COLUMN shoes   text CHECK (shoes IN ('yes', 'no', 'not_visible')),
  ADD CONSTRAINT training_samples_new_marks CHECK (num_nonnulls(cap, uniform, shoes) IN (0, 3) AND (labelled_at IS NOT NULL OR cap IS NULL));
