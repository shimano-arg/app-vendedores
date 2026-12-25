SELECT
  CAST(bank_code AS STRING) AS bank_code,
  bank_name AS nombre,
  country_code AS pais,
  swift_no,
  iban,
  absolute_entry
FROM `app-vendedores-shimano.shimano_app.sap_banks_raw`
WHERE bank_code IS NOT NULL
