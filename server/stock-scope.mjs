// Analysis does not simulate fills; backtests retain their main-board execution assumptions.
export const mainBoardPattern=/^(000|001|002|003|600|601|603|605)\d{3}$/;
export const analysisPattern=/^(000|001|002|003|300|301|600|601|603|605)\d{3}$/;
export const analysisScope='沪深主板或创业板非 ST A 股';
