import { parseHours } from '../js/live/levels.js';
import { cafeLocation } from './cafe-location.mjs';

export const APPLICATION_PHOTO_LIMIT = 4;

const DISTRICTS = ['Сүхбаатар', 'Чингэлтэй', 'Баянгол', 'Хан-Уул', 'Баянзүрх', 'Сонгинохайрхан'];
const CATEGORIES = ['Кафе', 'Коворкинг', 'Номын сан'];
const PURPOSES = ['Сурах', 'Ажиллах', 'Найзуудтай', 'Тухтай'];

export function validateApplication(input, fail) {
  const details = {};
  const text = (key, max, required = true) => {
    if (!required && input[key] != null && typeof input[key] !== 'string') details[key] = 'Текст оруулна уу';
    const value = typeof input[key] === 'string' ? input[key].trim() : '';
    if (required && !value) details[key] = 'Энэ талбарыг бөглөнө үү';
    else if (value.length > max) details[key] = `${max} тэмдэгтээс ихгүй`;
    return value;
  };
  const form = {
    cafe_name: text('cafe_name', 80), contact_name: text('contact_name', 80), phone: text('phone', 30), email: text('email', 200, false),
    district: text('district', 40), category: text('category', 40, false) || 'Кафе', address: text('address', 200), hours: text('hours', 20),
    description: text('description', 1000, false), extra: text('extra', 2000, false)
  };
  if (form.phone && form.phone.replace(/\D/g, '').length < 8) details.phone = '8 оронтой дугаар оруулна уу';
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) details.email = 'И-мэйл хаяг буруу байна';
  if (form.district && !DISTRICTS.includes(form.district)) details.district = 'Дүүргээ сонгоно уу';
  if (form.category && !CATEGORIES.includes(form.category)) details.category = 'Төрлөө сонгоно уу';
  if (form.hours && !parseHours(form.hours)) details.hours = 'Цагийг 08:00–22:00 хэлбэрээр оруулна уу';
  form.purposes = Array.isArray(input.purposes) ? [...new Set(input.purposes.filter(p => PURPOSES.includes(p)))] : [];
  form.seats = input.seats == null || input.seats === '' ? null : Number(input.seats);
  if (form.seats != null && (!Number.isInteger(form.seats) || form.seats < 1 || form.seats > 2000)) details.seats = '1–2000 хооронд бүхэл тоо';
  const photos = input.photos ?? [];
  if (!Array.isArray(photos) || photos.length > APPLICATION_PHOTO_LIMIT) details.photos = 'Кафены 0–4 зураг оруулна уу';
  if (Object.keys(details).length) fail(422, 'validation_failed', 'Маягтаа шалгана уу', details);
  const location = cafeLocation(input, {}, fail);
  form.lat = location.lat ?? null;
  form.lng = location.lng ?? null;
  return { form, photos, location };
}
