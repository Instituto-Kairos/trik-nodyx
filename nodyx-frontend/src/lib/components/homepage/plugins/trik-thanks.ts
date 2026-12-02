import type { WidgetPlugin } from './_types'
import TrikThanks from '../widgets/TrikThanks.svelte'

export default {
	id:      'trik-thanks',
	label:   'Agradecimentos (RPG)',
	icon:    '💜',
	desc:    'Carrossel de cards agradecendo aos contribuintes do RPG: nome, o que cada um contribuiu e, opcionalmente, um link. A lista é digitada direto no widget, uma pessoa por linha.',
	family:  'community',
	phase:   1,
	component: TrikThanks,
	schema: [
		{ key: 'heading', type: 'text', label: 'Título de seção', placeholder: 'ex : Agradecimentos', default: 'Agradecimentos' },
		{ key: 'intro', type: 'textarea', label: 'Mensagem de agradecimento', placeholder: 'ex : Este mundo só existe graças a vocês.', default: '' },
		{
			key: 'contributors', type: 'members', label: 'Contribuintes', default: '',
			hint: 'Busque os membros do site: o card mostra o avatar e o nome deles e leva ao perfil. A contribuição é opcional.',
			details: 'Cada pessoa é guardada como uma linha "usuário | contribuição".\n\nSe o nome não for de um membro (ex.: alguém de fora do site), ele aparece como cartão simples, só com o texto. Também dá para escrever "Nome | Contribuição | https://link" para dar um link a esse cartão.',
		},
		{
			key: 'layout', type: 'select', label: 'Disposição', default: 'carousel',
			options: [
				{ value: 'carousel', label: 'Carrossel de cards' },
				{ value: 'grid',     label: 'Grade (todos de uma vez)' },
			],
		},
		{
			key: 'autoplay', type: 'boolean', label: 'Avançar sozinho (carrossel)', default: true,
			hint: 'Pausa ao passar o mouse ou focar um card, e não roda para quem prefere menos movimento.',
		},
		{
			key: 'size', type: 'select', label: 'Tamanho', default: 'normal',
			options: [
				{ value: 'compact', label: 'Compacto' },
				{ value: 'normal',  label: 'Normal' },
				{ value: 'large',   label: 'Grande' },
			],
		},
		{ key: 'show_contribution', type: 'boolean', label: 'Mostrar a contribuição de cada um', default: true },
		{
			key: 'accent_color', type: 'color', label: 'Cor de destaque', default: '',
			hint: 'Apague o texto do campo ao lado (ex.: #a78bfa) para voltar à cor do tema.',
		},
	],
} satisfies WidgetPlugin
