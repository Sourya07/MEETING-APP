import type { Template } from './types';

export const TEMPLATES: Template[] = [
  { id: 'sales', label: 'Sales call', icon: 'briefcase', color: '#E7E9EA', context: 'Customer sales meeting. Focus on customer needs, objections, pricing, buying signals, next steps and who owns them.' },
  { id: 'discovery', label: 'Discovery', icon: 'search', color: '#E7E9EA', context: 'Discovery call. Capture pain points, current tools, budget, timeline, decision makers.' },
  { id: 'standup', label: 'Stand-up', icon: 'people', color: '#E7E9EA', context: 'Team stand-up. Capture per-person updates, blockers and follow-ups.' },
  { id: 'one-on-one', label: '1:1', icon: 'chatbubbles', color: '#E7E9EA', context: 'One-on-one. Capture feedback, goals, concerns and agreed follow-ups.' },
  { id: 'interview', label: 'Interview', icon: 'mic', color: '#E7E9EA', context: 'Interview. Capture questions asked, candidate answers, strengths and concerns.' },
  { id: 'general', label: 'Anything', icon: 'sparkles', color: '#E7E9EA', context: '' },
];

export const templateById = (id?: string) => TEMPLATES.find((t) => t.id === id) || TEMPLATES[TEMPLATES.length - 1];
