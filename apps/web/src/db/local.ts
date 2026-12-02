import type { Table } from 'dexie';
import { BASE_STORES, BaseDb, type Pending } from './base';

export type Currency = 'USD' | 'CDF' | 'EUR' | 'XAF';
export interface Company { id: string; code: string; name: string; currency: Currency }
export interface Customer extends Pending { id: string; code: string; companyCode: string; creditLimit: number; termsDays: number; riskClass: 'A' | 'B' | 'C' | 'D'; onHold: boolean; holdReason: string | null; version: number }
export interface Invoice extends Pending { id: string; companyCode: string; customerCode: string; invoiceNo: string; issueDate: string; dueDate: string; amount: number; openAmount: number; overrideBy: string | null; createdBy: string }
export interface Receipt extends Pending { id: string; companyCode: string; customerCode: string; receivedOn: string; amount: number; unapplied: number; reference: string; createdBy: string }
export interface CreditNote extends Pending { id: string; invoiceId: string; customerCode: string; amount: number; reason: string; createdBy: string }
export interface Promise_ extends Pending { id: string; companyCode: string; customerCode: string; amount: number; promisedDate: string; recordedOn: string; status: 'OPEN' | 'KEPT' | 'BROKEN'; recordedBy: string }
export interface DunningLetter { id: string; companyCode: string; letterNo: number; customerCode: string; level: number; asOf: string; overdue: number; maxDpd: number }

class ArDb extends BaseDb {
  declare companies: Table<Company, string>;
  declare customers: Table<Customer, string>;
  declare invoices: Table<Invoice, string>;
  declare receipts: Table<Receipt, string>;
  declare creditNotes: Table<CreditNote, string>;
  declare promises: Table<Promise_, string>;
  declare letters: Table<DunningLetter, string>;

  constructor() {
    super('creditdesk');
    this.version(1).stores({
      ...BASE_STORES,
      companies: 'id',
      customers: 'id, companyCode',
      invoices: 'id, companyCode, customerCode, dueDate',
      receipts: 'id, companyCode, customerCode',
      creditNotes: 'id, invoiceId, customerCode',
      promises: 'id, companyCode, customerCode, status',
      letters: 'id, companyCode, customerCode, asOf',
    });
  }
}

export const db = new ArDb();

export const ENTITY_TABLES: Record<string, string> = {
  company: 'companies',
  customer: 'customers',
  invoice: 'invoices',
  receipt: 'receipts',
  creditNote: 'creditNotes',
  promise: 'promises',
  dunningLetter: 'letters',
};
