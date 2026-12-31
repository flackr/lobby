import typescript from '@rollup/plugin-typescript';
import terser from '@rollup/plugin-terser';
import copy from 'rollup-plugin-copy';

const SPA_ROUTE_DIRS = [
  'login',
  'register',
  'guest',
  'profile',
  'sessions',
  'avatar',
  'friends',
  'authorize',
];

export default [{
    input: './src/server/index.ts',
    external: ['bcrypt', 'crypto', 'dotenv/config', 'finalhandler', 'formidable', 'pg', 'node:crypto', 'node:fs', 'node:http', 'node:process', 'nodemailer', 'serve-static', 'ws'],
    output: {
      file: './dist/server.min.js',
      format: 'es',
    },
    plugins: [typescript()]
  }, {
    input: './src/library/index.ts',
    output: {
      file: './dist/lobby.min.js',
      format: 'iife',
      name: 'lobby',
      sourcemap: true,
    },
    plugins: [typescript(), terser()]
  },
  {
    input: './src/public/index.ts',
    output: {
      file: './dist/bundle.min.js',
      format: 'iife',
      name: 'bundle',
      sourcemap: true,
    },
    plugins: [typescript(), terser(), copy({
      targets: [
        { src: 'src/public/index.html', dest: 'dist' },
        ...SPA_ROUTE_DIRS.map((route) => ({
          src: 'src/public/index.html',
          dest: `dist/${route}`,
        })),
        { src: 'src/public/avatar-editor.html', dest: 'dist' },
        { src: 'src/public/css/style.css', dest: 'dist/css' }
      ]
    })]
  }];
