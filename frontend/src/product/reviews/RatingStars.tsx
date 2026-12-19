import {Icon} from '../Icon';

/** Fill the fractional star without rounding a displayed 4.5 up to five.
 * The interactive version still has five whole-score buttons. */
export function RatingStar({score, position}: {score: number; position: number}) {
  const percent = Math.round((score - position + 1) * 100);
  if (percent <= 0) return <Icon name="star"/>;
  return <span className="rating-star">
    <Icon name="star" filled={percent >= 100}/>
    {percent < 100 && <span style={{clipPath: `inset(0 ${100 - percent}% 0 0)`}}><Icon name="star" filled/></span>}
  </span>;
}

export function RatingStars({score}: {score: number}) {
  return <span aria-hidden="true" className="product-stars">
    {[1,2,3,4,5].map(position => <RatingStar key={position} score={score} position={position}/>)}
  </span>;
}
