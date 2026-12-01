/**
 * R17 Frente B — /admin/usuarios reusa la pagina /usuarios top-level.
 *
 * Se mantiene como re-export para habilitar el namespace /admin/* sin
 * duplicar logica. Si en un bloque futuro se separa el CRUD extendido,
 * se desacopla aqui sin afectar /usuarios.
 */
export { default } from '../../usuarios/page';
