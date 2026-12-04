-- JusGo slot prices (Pricing -> Slot wise pricing: prices the owner set only for PlaynX on chosen slots, every week on a day or on one date).
-- They win over every other price (JusGo Partner API, Pricing): a date slot price, then a day slot price, then a date price, then the rules.
-- A weekly one is a pricing rule with priority 2 (a date price ranks 1, other rules 0); a date one is a date price marked from_slot_prices.
ALTER TABLE pricing_rules ADD COLUMN IF NOT EXISTS priority smallint NOT NULL DEFAULT 0;
ALTER TABLE pricing_date_slots ADD COLUMN IF NOT EXISTS from_slot_prices boolean NOT NULL DEFAULT false;
