'use client';
import { RouteError } from '../components/RouteBoundary';
export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={props.error} reset={props.reset} module="Lista de Espera" />;
}
