import { inject, provide, ref, type InjectionKey, type Ref } from 'vue';

export const showFieldNamesKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('showFieldNames');

/** Whether field lists show each field's JSON key next to its schema title (for STAC authors). */
export function provideShowFieldNames(show: Readonly<Ref<boolean>>): void {
  provide(showFieldNamesKey, show);
}

export function useShowFieldNames(): Readonly<Ref<boolean>> {
  return inject(showFieldNamesKey, ref(false));
}
