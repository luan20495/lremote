import type { Mode } from './gestures.js';

/** What each gesture does, as both apps tell it. */
export const GESTURES: Record<Mode, [string, string][]> = {
  pointer: [['Vuốt một ngón', 'đưa con trỏ'], ['Chạm', 'bấm chuột trái'], ['Chạm hai ngón', 'bấm chuột phải'], ['Giữ rồi vuốt', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
  touch: [['Chạm', 'bấm chuột trái tại đó'], ['Giữ', 'bấm chuột phải'], ['Vuốt một ngón', 'kéo, chọn chữ'], ['Vuốt hai ngón', 'cuộn'], ['Chụm hoặc mở hai ngón', 'thu, phóng'], ['Vuốt ba ngón', 'dời hình khi đang phóng']],
};
