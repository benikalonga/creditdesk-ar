import { useLiveQuery } from 'dexie-react-hooks';
import { formatMinor } from '@creditdesk/shared';
import { db } from '../db/local';
import { useScope } from './useScope';

export const today = () => new Date().toISOString().slice(0, 10);

export function useCompany() {
  const scope = useScope();
  const company = useLiveQuery(() => db.companies.get(scope.code), [scope.code]);
  const currency = company?.currency ?? 'USD';
  return { ...scope, company, currency, fmt: (n: number) => formatMinor(n, currency) };
}
