import {
  clsx,
  extendTailwindMerge,
  type ClassValue,
} from 'tailwind-variants/config';

const mergeClasses = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            '2xs',
            'ui-xs',
            'ui-sm',
            'ui',
            'ui-md',
            'ui-base',
            'ui-lg',
          ],
        },
      ],
      rounded: [
        {
          rounded: [
            'modal',
            'panel',
            'bubble',
            'card',
            'control',
            'item',
            'chip',
          ],
        },
      ],
      shadow: [
        {
          shadow: ['modal', 'popover', 'card'],
        },
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return mergeClasses(clsx(...inputs));
}
