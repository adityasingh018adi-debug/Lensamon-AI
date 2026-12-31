-- 0023 Compliance by shift, and the business type of each location.

-- [{"name": "Morning", "start": "06:00"}, ...] sorted by start; each shift runs until the next one starts. NULL = built-in default.
ALTER TABLE hygiene_settings ADD COLUMN shifts jsonb
  CHECK (shifts IS NULL OR (jsonb_typeof(shifts) = 'array' AND jsonb_array_length(shifts) BETWEEN 1 AND 4));

-- Which ready-made template the location started from. It gives no rights and changes no rules by itself.
ALTER TABLE branches ADD COLUMN industry text CHECK (industry IN ('cafe', 'restaurant', 'hotel', 'central_kitchen'));
