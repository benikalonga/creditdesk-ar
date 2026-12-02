-- Accounts receivable & credit control. Customers are opaque codes; contact details live in your CRM.

CREATE TABLE IF NOT EXISTS companies (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  currency CHAR(3) NOT NULL,
  next_letter_no INT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customers (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  credit_limit BIGINT NOT NULL,
  terms_days SMALLINT NOT NULL,
  risk_class ENUM('A','B','C','D') NOT NULL DEFAULT 'B',
  on_hold TINYINT(1) NOT NULL DEFAULT 0,
  hold_reason VARCHAR(200) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  KEY idx_customer_company (company_code),
  CONSTRAINT fk_customer_company FOREIGN KEY (company_code) REFERENCES companies (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoices (
  id CHAR(36) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  customer_code VARCHAR(32) NOT NULL,
  invoice_no VARCHAR(32) NOT NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  amount BIGINT NOT NULL,
  open_amount BIGINT NOT NULL,
  override_by VARCHAR(64) NULL,
  override_reason VARCHAR(200) NULL,
  created_by VARCHAR(64) NOT NULL,
  UNIQUE KEY uq_invoice_no (company_code, invoice_no),
  KEY idx_invoice_open (customer_code, open_amount),
  CONSTRAINT fk_invoice_customer FOREIGN KEY (customer_code) REFERENCES customers (code),
  CONSTRAINT chk_invoice_open CHECK (open_amount BETWEEN 0 AND amount)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS receipts (
  id CHAR(36) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  customer_code VARCHAR(32) NOT NULL,
  received_on DATE NOT NULL,
  amount BIGINT NOT NULL,
  unapplied BIGINT NOT NULL,
  reference VARCHAR(60) NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  KEY idx_receipt_customer (customer_code),
  CONSTRAINT fk_receipt_customer FOREIGN KEY (customer_code) REFERENCES customers (code),
  CONSTRAINT chk_receipt_unapplied CHECK (unapplied BETWEEN 0 AND amount)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS credit_notes (
  id CHAR(36) NOT NULL PRIMARY KEY,
  invoice_id CHAR(36) NOT NULL,
  amount BIGINT NOT NULL,
  reason ENUM('PRICE_DISPUTE','RETURN','DAMAGED','GOODWILL','BILLING_ERROR') NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_cn_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id CHAR(36) NOT NULL,
  receipt_id CHAR(36) NULL,
  credit_note_id CHAR(36) NULL,
  amount BIGINT NOT NULL,
  allocated_on DATE NOT NULL,
  KEY idx_alloc_invoice (invoice_id),
  CONSTRAINT fk_alloc_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id),
  CONSTRAINT fk_alloc_receipt FOREIGN KEY (receipt_id) REFERENCES receipts (id),
  CONSTRAINT fk_alloc_cn FOREIGN KEY (credit_note_id) REFERENCES credit_notes (id),
  CONSTRAINT chk_alloc_source CHECK ((receipt_id IS NULL) <> (credit_note_id IS NULL)),
  CONSTRAINT chk_alloc_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS promises (
  id CHAR(36) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  customer_code VARCHAR(32) NOT NULL,
  amount BIGINT NOT NULL,
  promised_date DATE NOT NULL,
  recorded_on DATE NOT NULL,
  status ENUM('OPEN','KEPT','BROKEN') NOT NULL DEFAULT 'OPEN',
  recorded_by VARCHAR(64) NOT NULL,
  KEY idx_promise_customer (customer_code, status),
  CONSTRAINT fk_promise_customer FOREIGN KEY (customer_code) REFERENCES customers (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dunning_letters (
  id CHAR(36) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  letter_no INT UNSIGNED NOT NULL,
  customer_code VARCHAR(32) NOT NULL,
  level TINYINT NOT NULL,
  as_of DATE NOT NULL,
  overdue BIGINT NOT NULL,
  max_dpd INT NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  UNIQUE KEY uq_letter_no (company_code, letter_no),
  KEY idx_letter_customer (customer_code, as_of),
  CONSTRAINT fk_letter_customer FOREIGN KEY (customer_code) REFERENCES customers (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
