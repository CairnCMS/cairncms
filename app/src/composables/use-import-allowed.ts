import { usePermissionsStore } from '@/stores/permissions';
import { useUserStore } from '@/stores/user';
import { computed, type ComputedRef, type Ref } from 'vue';

/**
 * Whether the current user may import into a collection, by the rule the import endpoint applies: administrators
 * anywhere, and other users outside the system collections when they can both create and update.
 */
export function useImportAllowed(collection: Ref<string>): ComputedRef<boolean> {
	const userStore = useUserStore();
	const permissionsStore = usePermissionsStore();

	return computed(() => {
		if (userStore.isAdmin) return true;
		if (collection.value.startsWith('directus_')) return false;

		return (
			permissionsStore.hasPermission(collection.value, 'create') &&
			permissionsStore.hasPermission(collection.value, 'update')
		);
	});
}
