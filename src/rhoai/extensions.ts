export const extensions = [
  {
    type: 'app.area',
    properties: { id: 'configiq-gpu-test', featureFlags: [] },
  },
  {
    type: 'app.navigation/section',
    properties: {
      id: 'community-plugins', title: 'Community plugins', group: '9_plugins',
      iconRef: () => import(/* webpackMode: "eager" */ './CommunityNavIcon'),
    },
  },
  {
    type: 'app.navigation/href',
    properties: {
      id: 'configiq-gpu-test', title: 'GPU test', section: 'community-plugins',
      href: '/configiq-gpu-test', path: '/configiq-gpu-test/*',
    },
  },
  {
    type: 'app.route',
    properties: {
      path: '/configiq-gpu-test/*',
      component: () => import(/* webpackMode: "eager" */ '~/app/App'),
    },
  },
];
export default extensions;
