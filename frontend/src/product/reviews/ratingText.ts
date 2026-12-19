import type { CatalogRating } from '../catalog/catalogEntries';
import { productCopy } from '../copy';
import type { StorefrontLocale } from '../locale';

const countLabel: Record<StorefrontLocale, string> = {
  en: 'Ratings', de: 'Bewertungen', ru: 'Оценок', pl: 'Liczba ocen',
  es: 'Valoraciones', fr: 'Nombre de notes', it: 'Valutazioni',
};

const reviewLabel: Record<StorefrontLocale, string> = {
  en: 'Reviews', de: 'Bewertungen', ru: 'Отзывы', pl: 'Opinie',
  es: 'Reseñas', fr: 'Avis', it: 'Recensioni',
};

/** A missing response is not evidence that nobody has rated the item. */
export function sharedRatingText(rating: CatalogRating | undefined, locale: StorefrontLocale) {
  return rating ? ratingText(rating, locale) : reviewLabel[locale];
}

export function ratingText(rating: CatalogRating, locale: StorefrontLocale) {
  if (rating.average === null || !rating.count) return productCopy[locale].noReviews;
  const average = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(rating.average);
  return average + ' / 5 · ' + countLabel[locale] + ': ' + rating.count.toLocaleString(locale);
}
