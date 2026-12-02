-- Synthetic local acceptance data only, not production seeds.
INSERT INTO catalogs (id, key, label, collection, sequence) VALUES
('10000000-0000-4000-8000-000000000001', 'f2a_strategies', 'Test strategies', 'test', 1);
INSERT INTO catalog_values (id, catalog_id, parent_id, code, value, sequence) VALUES
('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', NULL, 'STRATEGIES', 'Strategies', 1),
('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'CC', 'Covered call', 3),
('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'CSP', 'Cash secured put', 2);
CREATE ROLE catalog_test_reader NOLOGIN;
GRANT USAGE ON SCHEMA public TO catalog_test_reader;
GRANT SELECT ON catalogs, catalog_values TO catalog_test_reader;
