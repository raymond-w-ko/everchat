CREATE TABLE `everchat_tenant` (
  `id` varbinary(16) NOT NULL,
  `created` bigint(20) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `everchat_tenant_ck1` CHECK (octet_length(`id`) = 16)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin ROW_FORMAT=DYNAMIC;
