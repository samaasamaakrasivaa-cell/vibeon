-- Домашка каждого закреплённого урока хранится отдельно, чтобы смена урока её не затирала.
ALTER TABLE "Homework" ADD COLUMN "byTemplate" JSONB NOT NULL DEFAULT '{}';
