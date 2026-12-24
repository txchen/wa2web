export const extraSeries = [
  {
    edition: "IC",
    title: "雪融化、然后直到再次飘落时",
    chapters: [
      { scene: "5000", title: "序章　二年前" },
      { scene: "5001", title: "第一章　春" },
      { scene: "5002", title: "第二章　夏" },
      { scene: "5003", title: "第三章　秋" },
      { scene: "5004", title: "终章　十一月" },
    ],
  },
  {
    edition: "CC",
    title: "忘记歌唱的偶像",
    chapters: [
      { scene: "5100", title: "序章　一个月后的，那个女孩" },
      { scene: "5101", title: "第一章　一年后的，那首歌" },
      { scene: "5102", title: "第二章　两年后的，那场雪" },
      { scene: "5103", title: "第三章　三年后的，那份思念" },
      { scene: "5104", title: "终章　传达不到的声音" },
    ],
  },
] as const;

export function extraChapter(scene: string) {
  for (const series of extraSeries) {
    const entry = series.chapters.find(item => item.scene === scene);
    if (entry) return { series: series.title, chapter: entry.title };
  }
  return null;
}
