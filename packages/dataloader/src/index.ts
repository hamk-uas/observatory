import { buildSTACFrom } from '@observatory/stac';

export { buildSTACFrom } from '@observatory/stac';
export type {
  STACChildComponentRef,
  STACComponentType,
  STACLink,
} from '@observatory/stac';

export interface LoadSTACOptions {
  href: string;
}

export async function loadSTAC({ href }: LoadSTACOptions) {
  return buildSTACFrom(href);
}