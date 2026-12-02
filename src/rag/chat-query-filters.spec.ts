import { parseChatQueryFilters } from './chat-query-filters';

describe('parseChatQueryFilters', () => {
  it.each([
    ['Việc DevOps ở Hà Nội', { location: 'ha-noi' }],
    ['senior backend ở TP.HCM', { location: 'ho-chi-minh', level: 'Senior' }],
    ['việc ở sài gòn', { location: 'ho-chi-minh' }],
    ['job o da nang', { location: 'da-nang' }],
    ['Hà Nội hoặc TP.HCM', {}],
    ['có việc cho fresher không', { level: 'Junior' }],
    ['thực tập sinh frontend', { level: 'Internship' }],
    ['tìm việc team lead', { level: 'Lead' }],
    ['junior hoặc senior đều được', {}],
    ['engineering manager', {}],
    ['lương trên 30 triệu', { minSalary: 30_000_000 }],
    ['từ 25tr', { minSalary: 25_000_000 }],
    ['lương >40tr', { minSalary: 40_000_000 }],
    ['ít nhất 30.5 triệu', { minSalary: 30_500_000 }],
    ['lương trên 2000$', {}],
    ['trên 2000 usd', {}],
    ['từ 2 năm kinh nghiệm', {}],
    ['làm remote', { formOfWork: 'Remote' }],
    ['việc làm từ xa', { formOfWork: 'Remote' }],
    ['part-time cho sinh viên', { formOfWork: 'Part-time' }],
    ['hybrid ở Hà Nội', { location: 'ha-noi', formOfWork: 'Hybrid' }],
    ['Docker là gì?', {}],
  ])('%s', (message, expected) => {
    expect(parseChatQueryFilters(message)).toEqual(expected);
  });
});
