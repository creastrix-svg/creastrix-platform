import {render} from '@testing-library/react';
import {expect, it} from 'vitest';
import {RatingStars} from './RatingStars';

it.each([[4.5, 4, 50], [3.7, 3, 70], [5, 5, 0], [0, 0, 0]])(
  'shows %s without rounding the last star to a whole vote', (score, full, fraction) => {
    const {container} = render(<RatingStars score={score}/>);
    const stars = container.querySelector('.product-stars')!;
    expect(stars.children).toHaveLength(5);
    expect(stars.querySelectorAll('.rating-star > svg[fill="currentColor"]')).toHaveLength(full);
    const overlay = stars.querySelector<HTMLElement>('.rating-star > span');
    if (fraction) expect(overlay?.style.clipPath).toBe(`inset(0 ${100 - fraction}% 0 0)`);
    else expect(overlay).toBeNull();
  },
);
