-- Public SKU is independent of the import identity and the slug.
CREATE SEQUENCE "Tariff_sku_seq" AS INTEGER MINVALUE 100001 START WITH 100001 NO CYCLE;
ALTER TABLE "Tariff" ADD COLUMN "sku" INTEGER NOT NULL DEFAULT nextval('"Tariff_sku_seq"');
ALTER SEQUENCE "Tariff_sku_seq" OWNED BY "Tariff"."sku";
CREATE UNIQUE INDEX "Tariff_sku_key" ON "Tariff" ("sku");
ALTER TABLE "Tariff" ADD CONSTRAINT "Tariff_sku_min" CHECK ("sku" >= 100001);
