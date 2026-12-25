// The company slots rotate. Describe the link, without hard-coding the current sponsor.
function sponsors(prefix, group, website) {
	const images = { [prefix + '/sponsorkit/sponsors.svg']: group };
	for (let i = 0; i < 6; i++) {
		const url = `https://opencollective.com/husky/tiers/company/${i}/avatar.svg?avatarHeight=120`;
		images[url] = website + ' ' + (i + 1);
	}
	return images;
}

export default {
	site: { name: 'Husky', repositoryUrl: 'https://github.com/typicode/husky' },
	fallbackTitles: {
		'index.md': 'Husky — Native Git hooks',
		'es/index.md': 'Husky — Hooks nativos de Git',
		'ru/index.md': 'Husky — Хуки Git',
		'zh/index.md': 'Husky — 原生 Git 钩子'
	},
	fallbackImageAlts: {
		'index.md': sponsors('.', 'Husky sponsors on GitHub', 'Open Collective sponsor website'),
		'es/index.md': sponsors(
			'..',
			'Patrocinadores de Husky en GitHub',
			'Sitio del patrocinador de Open Collective'
		),
		'ru/index.md': sponsors('..', 'Спонсоры Husky на GitHub', 'Сайт спонсора Open Collective'),
		'zh/index.md': sponsors('..', 'Husky 的 GitHub 赞助者', 'Open Collective 赞助商网站')
	}
};
