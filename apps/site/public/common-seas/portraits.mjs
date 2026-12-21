const staff = [
  ["", "", "", "#fad3a2"],
  ["", "", "", "#a7dbd3"],
  ["", "", "", "#cabbef"],
];
export function portrait(i) {
  const skin = ["#b76641", "#d89569", "#edb382"][i],
    hair = ["#372b35", "#273f52", "#b35c38"][i],
    shirt = ["#006a68", "#934233", "#3b5484"][i];
  return `<svg viewBox="0 0 56 56" class="portrait" aria-hidden="true"><rect width="56" height="56" rx="28" fill="${staff[i][3]}"/><path d="M5 59Q7 40 27 39T51 59" fill="${shirt}"/><path d="M24 34v9q4 5 8 0v-9" fill="${skin}"/><path fill="${hair}" d="M12 31Q5 7 27 6q21 0 17 26l-4 5H15Z"/>${i === 0 ? '<circle cx="15" cy="13" r="8" fill="#372b35"/>' : ""}<ellipse cx="28" cy="26" rx="13" ry="15" fill="${skin}"/><path d="M13 23Q10 5 28 6q17 0 16 18Q32 21 29 12Q26 21 13 23" fill="${hair}"/>${i === 1 ? '<path d="M14 22Q20 1 37 12Q18 3 12 16L8 42L22 45Q10 32 14 22" fill="#273f52"/>' : ""}<g fill="#243033"><circle cx="23" cy="26" r="1.5"/><circle cx="34" cy="26" r="1.5"/></g><path d="M24 33q4 4 8 0" stroke="#622f24" stroke-width="1.8" fill="none" stroke-linecap="round"/>${i === 2 ? '<g fill="none" stroke="#2b4446" stroke-width="1.6"><circle cx="22" cy="26" r="4.7"/><circle cx="34" cy="26" r="4.7"/><path d="M27 26h2"/></g>' : ""}</svg>`;
}
