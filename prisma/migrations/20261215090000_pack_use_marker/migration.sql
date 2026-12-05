-- Keep legacy rows unknown. New packs start unused.
ALTER TABLE "Pack" ADD COLUMN "used" BOOLEAN;
ALTER TABLE "Pack" ALTER COLUMN "used" SET DEFAULT false;

-- Record the first deduction regardless of the application version making it.
-- A later balance correction cannot erase evidence of use.
CREATE FUNCTION mark_pack_use() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."used" IS TRUE OR NEW."lessonsLeft" < OLD."lessonsLeft" THEN
    NEW."used" := true;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mark_pack_use
BEFORE UPDATE OF "lessonsLeft", "used" ON "Pack"
FOR EACH ROW EXECUTE FUNCTION mark_pack_use();
