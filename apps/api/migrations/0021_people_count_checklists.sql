-- 0021 People count rules (station or desk unattended, queue, someone too long in a room) and more checklist groups.

ALTER TABLE ai_rules DROP CONSTRAINT ai_rules_detection_type_check;
ALTER TABLE ai_rules ADD CONSTRAINT ai_rules_detection_type_check CHECK (detection_type IN
  ('person', 'vehicle', 'intrusion', 'loitering', 'tamper', 'obstruction', 'smoke', 'fire', 'object', 'custom', 'ppe', 'hand_hygiene', 'area_check', 'people_count'));

ALTER TABLE hygiene_checklist_items DROP CONSTRAINT hygiene_checklist_items_category_check;
ALTER TABLE hygiene_checklist_items ADD CONSTRAINT hygiene_checklist_items_category_check CHECK (category IN
  ('opening', 'cleaning', 'closing', 'pest_control', 'waste', 'receiving', 'food_safety', 'guest_areas', 'rooms', 'safety'));
