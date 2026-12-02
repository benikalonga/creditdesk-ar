import { receivableCommands } from '../domain/receivables';
import type { CommandRegistry } from './engine';

export const registry: CommandRegistry = {
  ...receivableCommands,
};
